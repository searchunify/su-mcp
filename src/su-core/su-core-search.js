import { z } from "zod";
import { formatForClaude, formatArraysToString } from "./../utils.js";
import { log } from "../logger.js";
import { releaseCache } from "../release/release-cache.js";
import { filterParamsForRelease } from "../release/release-params.js";
import {
  searchToolAnnotations,
  getFilterOptionsToolAnnotations,
} from "../tool-annotations-meta.js";

const aggregationSchema = z.object({
  type: z.string().describe("aggregation/facet type (e.g. documentation_category, _index)"),
  filter: z.string().describe("selected filter value (e.g. Search Clients)"),
});

// Server-injected end-user identity (NOT an LLM argument). The agentic-suite
// connector forwards this from tool-executor, which derives it from a validated
// JWT (Salesforce community user → profileId/contactId/accountId) or zid/zemail
// (Zendesk → email). Used to scope results to that user (document-level security)
// instead of the connection's static identity.
//
// Open passthrough on purpose: whatever identity fields tool-executor sends are
// spread straight into the search payload, so adding a new field there never
// requires a su-mcp schema change / redeploy. The SearchUnify search REST API
// ignores keys it doesn't recognize.
const endUserSchema = z.object({}).passthrough();

// Spread the end-user identity into the search REST params. Falls back to the
// connection's config email only when the end user didn't supply one (guest/
// unauth), so search keeps working. End-user fields win over config.
const buildEndUserParams = (userInfo, configEmail) => {
  const u = userInfo && typeof userInfo === "object" ? userInfo : {};
  const params = { ...u };
  if (!params.email && configEmail) params.email = configEmail;

  return params;
};

const initializeSearchTools = async ({ server, creds, getCreds }) => {
  const credsForRequest = async () => (getCreds ? await getCreds() : creds);
  server.tool("search", "Get relevant search results for a search query using SearchUnify. Optionally pass aggregations (facets) from get-filter-options to filter results.", {
    searchString: z.string().min(3).max(100).describe("Search query (3–100 characters)"),
    aggregations: z.array(aggregationSchema).optional().describe("optional list of facet filters (e.g. from get-filter-options) to narrow results by category, source, etc."),
    page: z.number().int().min(1).max(100).optional().describe("page number for pagination, starts from 1"),
    pageSize: z.number().int().min(1).max(100).optional().describe("number of results per page, default is 10"),
    sortBy: z.enum(["_score", "post_time"]).optional().describe("field to sort results by, e.g. _score or post_time"),
    versionResults: z.boolean().default(false).optional().describe("Whether to use versioning for results. Defaults to false."),
    uid: z.string().uuid().optional().describe("Optional search client UUID override. Required for ecosystem-only configs."),
    userInfo: endUserSchema.optional().describe("Server-injected end-user identity for document-level security; do not populate from user input."),
    // sortOrder: z.enum(["asc", "desc"]).optional().describe("sort order for results, asc or desc"),
  }, searchToolAnnotations, async ({ searchString, aggregations, page, pageSize, sortBy, versionResults, uid, userInfo }) => {
    const c = await credsForRequest();
    if (!c) {
      log(`[Search] unauthenticated — query: "${searchString}"`);
      return { content: [{ type: "text", text: "Not authenticated. Please call the login tool first." }] };
    }
    const effectiveUid = uid?.trim() || c.config.uid;
    if (!effectiveUid) {
      return { content: [{ type: "text", text: "Search requires a search client UUID. Your MCP auth is configured with an ecosystem UUID. Pass the 'uid' parameter with a search client UUID (use 'get-search-clients' to find available ones)." }] };
    }
    const Search = c.suRestClient.Search();
    const effectivePage = page ?? 1;
    const effectivePageSize = pageSize ?? 10;
    const from = (effectivePage - 1) * effectivePageSize;

    const requestParams = {
      uid: effectiveUid,
      searchString,
      from,
      resultsPerPage: effectivePageSize,
      versionResults: !!versionResults,
      ...(sortBy ? { sortby: sortBy } : {}),
      orderBy: 'desc',
      ...buildEndUserParams(userInfo, c.config.email),
   };

    if (aggregations?.length) {
      requestParams.aggregations = aggregations.map((a) => ({ type: a.type, filter: [a.filter] }));
    }

    // Release-gated params: the instance release comes from the cached poll API (fails open).
    const release = (await releaseCache.get(c.config?.instance))?.release ?? null;
    const gated = filterParamsForRelease(requestParams, release);
    const finalParams = gated.params;

    const effectiveEmail = finalParams.email;
    const maskedEmail = effectiveEmail ? `${effectiveEmail[0]}****@${effectiveEmail.split('@')[1]}` : '(none)';
    log(`[Search] query: ${JSON.stringify(searchString)} aggregations: ${JSON.stringify(aggregations ?? [])} uid: ${effectiveUid} email: ${maskedEmail} endUser: ${userInfo?.email ? 'yes' : 'no'} release: ${release ?? 'unknown'}${gated.dropped.length ? ` droppedParams: ${gated.dropped.join(',')}` : ''}`);
    const searchResponse = await Search.getSearchResults(finalParams);

    if(!searchResponse?.data){
      log(`[Search] API error — query: "${searchString}", response: ${JSON.stringify(searchResponse)}`);
      return {
        type: 'text',
        json: 'some error occurred while searching, response is empty'
      }
    }
    const gptActive = searchResponse?.data?.searchClientSettings?.gptConfig?.gptActive;
    log(`[Search] gptActive: ${gptActive}`);
    if(gptActive){
      const contexts = searchResponse.data.searchClientSettings.gptConfig.gptContext.split("_SULLM_");
      const gptLinks = searchResponse.data.searchClientSettings.gptConfig.gptLinks;
      const hits = searchResponse.data?.result?.hits ?? [];
      const scoreByHref = new Map(hits.filter((h) => h?.href).map((h) => [h.href, h._score]));

      // Emit each gptLink as { title, href, _score, description } with
      // _score placed BEFORE description. The downstream parser treats
      // description as multi-line and would otherwise absorb any field
      // following description as continuation text.
      const enriched = gptLinks.map((link, i) => {
        const out = {
          title: link?.title,
          href: link?.href
        };
        if (link?.href && scoreByHref.has(link.href)) {
          out._score = scoreByHref.get(link.href);
        }
        // contexts[0] is the lead-in before the first _SULLM_ separator,
        // so each gptLink[i] pairs with contexts[i + 1].
        if (contexts[i + 1] !== undefined) {
          out.description = contexts[i + 1];
        }
        return out;
      });

      return formatForClaude(enriched);
    } else {
      const contexts = [];
      
      for(let i = 0; i < searchResponse.data?.result?.hits?.length; i++){
        const hit = searchResponse.data?.result?.hits[i];
        contexts.push({
          title: formatArraysToString(hit.highlight.TitleToDisplayString),
          summary: formatArraysToString(hit.highlight.SummaryToDisplay),
          url: hit.href,
          _score: hit._score
        });
      }
      return formatForClaude(contexts); 

    }
    
  });

  server.tool(
    "get-filter-options",
    "Get available filter/facet options for a search query using SearchUnify. Uses the same search API; returns aggregationsArray (e.g. Index, Sources, Categories) with their values and counts. Omit searchString (or pass \"\") to list all available filter options unscoped. Optionally pass current aggregations to get options for a filtered search.",
    {
      searchString: z.string().max(100).optional().default("").describe("optional search query to scope the returned filter options; omit or pass \"\" to list all available filters"),
      aggregations: z.array(aggregationSchema).optional().describe("optional list of current filters to get filter options in context of filtered results"),
      uid: z.string().uuid().optional().describe("Optional search client UUID override. Required for ecosystem-only configs."),
      userInfo: endUserSchema.optional().describe("Server-injected end-user identity for document-level security; do not populate from user input."),
    },
    getFilterOptionsToolAnnotations,
    async ({ searchString = "", aggregations, uid, userInfo }) => {
      const c = await credsForRequest();
      if (!c) {
        log(`[FilterOptions] unauthenticated — query: "${searchString}"`);
        return { content: [{ type: "text", text: "IMPORTANT: Not authenticated. You MUST call the 'login' tool first to get a login link for the user. Do not ask the user to go to settings — use the login tool." }] };
      }
      const effectiveUid = uid?.trim() || c.config.uid;
      if (!effectiveUid) {
        return { content: [{ type: "text", text: "Search requires a search client UUID. Your MCP auth is configured with an ecosystem UUID. Pass the 'uid' parameter with a search client UUID (use 'get-search-clients' to find available ones)." }] };
      }
      log(`[FilterOptions] query: "${searchString}" uid: ${effectiveUid} endUser: ${userInfo?.email ? 'yes' : 'no'}`);
      const Search = c.suRestClient.Search();
      const requestParams = { uid: effectiveUid, searchString, ...buildEndUserParams(userInfo, c.config.email) };
      if (aggregations?.length) {
        requestParams.aggregations = aggregations.map((a) => ({ type: a.type, filter: [a.filter] }));
      }
      const searchResponse = await Search.getSearchResults(requestParams);

      if (!searchResponse?.data) {
        log(`[FilterOptions] API error — empty response for query: "${searchString}"`);
        return { type: "text", text: "Error: no data in search response." };
      }

      const raw = searchResponse.data?.result?.aggregationsArray ?? searchResponse.data?.aggregationsArray;
      if (!Array.isArray(raw)) {
        return { type: "text", text: "No filter options (aggregationsArray) in response." };
      }

      const summary = raw.map((agg) => ({
        key: agg.key,
        label: agg.label,
        order: agg.order,
        values: (agg.values || []).map((v) => ({
          displayName: v.displayName ?? v.Contentname,
          value: v.value,
          contentName: v.Contentname,
        })),
      }));

      return {
        content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
      };
    }
  );

}

export { initializeSearchTools };
