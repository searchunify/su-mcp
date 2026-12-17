import { z } from "zod";
import { log } from "../logger.js";
import { agenticSuiteAnalyticsToolAnnotations } from "../tool-annotations-meta.js";
import { AGENTIC_REPORT_TYPES, agenticAnalyticsFieldShape, handleAgenticAnalyticsReport } from "./index.js";
import { jsonTextResult } from "./shared.js";
import { CASE_QA_REPORT_TYPES, CASE_QA_REPORT_MEANINGS } from "./case-qa.js";
import { SUPPORT_AGENT_REPORT_TYPES, SUPPORT_AGENT_REPORT_MEANINGS } from "./support-agent.js";
import { AGENT_PARTNER_REPORT_TYPES } from "./agent-partner.js";
import { LLM_USAGE_REPORT_TYPES, LLM_USAGE_REPORT_MEANINGS } from "./llm-usage.js";

/**
 * `agentic-suite-analytics` MCP tool — the Agentic Suite Analytics reportTypes as their own tool,
 * separate from the core `analytics` tool (search / content gap / conversions / sessions /
 * leadership). They hit a different service (agentic-suite-analytics through the admin-server
 * gateway), need a different credential scope (`AgenticAnalytics`) and take their parameters in
 * one `agenticParams` object instead of the core tool's flat date/count fields, so an admin can
 * enable, prompt and audit them independently of core search analytics (connectors syncs each
 * MCP tool into its own `platform_tools` row: this one becomes `su_mcp_2__agentic_suite_analytics`).
 *
 * Everything agentic-specific (enum values, field shape, dispatch) lives in ./index.js and the
 * domain files; this file only owns the tool registration and its description.
 */
export const AGENTIC_SUITE_ANALYTICS_TOOL_NAME = "agentic-suite-analytics";

/** Same wording as the other SearchUnify tools so clients recognise the login nudge. */
const NOT_AUTHENTICATED_TEXT =
  "IMPORTANT: Not authenticated. You MUST call the 'login' tool first to get a login link for the user. Do not ask the user to go to settings — use the login tool.";

const EXPORT_SUFFIX = /Export$/;

/**
 * Comma list where every `<x>Export` twin collapses into a `(+Export)` marker on `<x>`;
 * an `*Export` report with no base twin (agentPartnerFeedbackExport) is listed as-is.
 */
const catalogLine = (values) => {
  const set = new Set(values);

  return values
    .filter((v) => !EXPORT_SUFFIX.test(v) || !set.has(v.replace(EXPORT_SUFFIX, "")))
    .map((v) => (set.has(`${v}Export`) ? `${v} (+Export)` : v))
    .join(", ");
};

/**
 * One "  • <reportType> - <meaning>" bullet per report (the id stays verbatim so the catalog test
 * and the enum agree); a report without a meaning is listed by id alone.
 */
const describedCatalog = (values, meanings) =>
  values.map((v) => (meanings[v] ? `${v} - ${meanings[v]}` : v));

const AGENT_PARTNER_DISCOVERY_REPORT_TYPES = [
  AGENT_PARTNER_REPORT_TYPES.agentPartnerSearchClients,
  AGENT_PARTNER_REPORT_TYPES.agentPartnerTagTrendsFilterAgents,
  AGENT_PARTNER_REPORT_TYPES.agentPartnerTagTrendsFilterProducts,
  AGENT_PARTNER_REPORT_TYPES.agentPartnerFeedbackFeatureTypes,
  AGENT_PARTNER_REPORT_TYPES.agentPartnerFeedbackAgentNames,
];

/**
 * "Title" + "  • bullet" lines; sections are separated by a blank line. Plain text on purpose:
 * admin UIs show tool descriptions verbatim (no markdown), so bold/backtick markers would only
 * be noise there, while MCP clients and LLMs read plain sections just as well.
 */
export const section = (title, bullets) => [title, ...bullets.map((b) => `  • ${b}`)].join("\n");

/**
 * Tool description as plain-text sections, built from the domain report-type constants so the
 * catalog can never drift from the `reportType` enum.
 */
export const buildAgenticSuiteAnalyticsDescription = () => {
  const caseQa = Object.values(CASE_QA_REPORT_TYPES);
  const supportAgent = Object.values(SUPPORT_AGENT_REPORT_TYPES);
  const agentPartner = Object.values(AGENT_PARTNER_REPORT_TYPES);
  const llmUsage = Object.values(LLM_USAGE_REPORT_TYPES);
  const discovery = new Set(AGENT_PARTNER_DISCOVERY_REPORT_TYPES);
  const agentPartnerGroup = (prefix) => agentPartner.filter((v) => v.startsWith(prefix) && !discovery.has(v));

  return [
    "Agentic Suite Analytics from SearchUnify - Case QA & agent scorecards, Support Agent (bot/conversation) analytics, Agent Partner self-service reporting, and LLM token/cost consumption.",
    "Separate service from the core analytics tool (search, content gap, conversions, sessions, leadership): never use this tool for those. Requires a token/API key scoped AgenticAnalytics; without it every call returns \"You are not authorized\".",
    section("How to call", [
      "Analytics and reporting requests (KPIs, trends, sessions, scorecards, usage, \"data for these reports\") are not knowledge-base questions: call this tool directly, one call per reportType, and do not run a knowledge search for them.",
      "Pick one reportType per call and pass that report's parameters as a flat JSON object in agenticParams (its field description lists the fields per report).",
      "No top-level startDate/endDate/count here: dates, filters and pagination travel inside agenticParams.",
      "Resolve names to ids with the discovery reportTypes below (call them first); never ask the end user for a uid or id.",
      "When the user names reportTypes, or asks for all the data / a dashboard summary, run every named report right away with defaults instead of asking first: datePreset last30Days when no period is given, all agents when none is named, page 1 of sessions.",
      "supportAgentSessionTranscript needs a sessionId: take it from a supportAgentSessions result in the same turn (the most recent session unless the user pointed at one); never ask the user for a sessionId.",
      "Never invent ids: a uid, indexName, agentIds, sessionId or caseId comes from a discovery report, from the page context described below, or from the user; when none of those has it, run the discovery report first.",
      "Copy ids character for character. They are checked before a report runs: an agent name or a near-miss uid in agentIds / uid is corrected automatically and the response starts with a note saying what was corrected; an unrecognised one returns an invalid_<field> error whose choices list the valid ids with their names - pick from it and call again, never ask the user for an id.",
      'Example call: {"reportType": "supportAgentKpis", "agenticParams": {"datePreset": "last30Days", "agentIds": ["<agent uid>"]}} - everything except reportType goes inside agenticParams.',
    ]),
    section("Which reports for which admin-panel page", [
      "Messages sent from the Agentic Suite admin panel end with a page context: [Context: source: agentic-suite-analytics, product: <page>, tab: <tab>, startDate: <date>, endDate: <date>, and sometimes searchClientUid / searchClientName or agentUids / agentNames]. product and tab name the page the admin is looking at and source names the sender; none of the three is an id, so never pass source, product or tab as uid, indexName, agentIds or any other parameter.",
      `product AI Support Agent = section 2. tab overview = the Overview tiles and charts: ${SUPPORT_AGENT_REPORT_TYPES.supportAgentKpis} for every headline number (Total Chats, Avg Chats per Session, Avg Messages per Chat, CSAT, Contained / Handover / Abandoned), then the trend, outcome-distribution and sankey reports; tab sentiment = ${SUPPORT_AGENT_REPORT_TYPES.supportAgentSentimentOverview} and ${SUPPORT_AGENT_REPORT_TYPES.supportAgentSentimentTrend}; tab chat-logs = ${SUPPORT_AGENT_REPORT_TYPES.supportAgentSessions}, then ${SUPPORT_AGENT_REPORT_TYPES.supportAgentSessionTranscript} for one session. agentUids in the context are the agents selected in the page's Agent filter: pass them as agentIds on every Support Agent report so the numbers match the page; without agentUids the page shows all agents, so send no agentIds.`,
      `product AI Case Quality Auditor = section 1. tab overview = ${CASE_QA_REPORT_TYPES.caseQaMetrics}, ${CASE_QA_REPORT_TYPES.caseQaCaseDetails}, ${CASE_QA_REPORT_TYPES.caseQaInsights}; tab agent-score-card = ${CASE_QA_REPORT_TYPES.agentScoreCardMetrics}. agentUids in the context are the support agents selected on the page: pass them as the agent filter.`,
      `product AI Agent Partner = section 3 (tabs overview, adoption, feedback); product Agent Helper = the agentPartnerFeedback reports. uid is the context's searchClientUid; without one, call ${AGENT_PARTNER_REPORT_TYPES.agentPartnerSearchClients} and ask the user which search client, never guess.`,
      "startDate and endDate in the context are the default period for every report on that page; a period the user types wins.",
      "A question about a number the page shows (\"total chats in last 30 days?\", \"what is the CSAT?\") asks for the report behind that tile for the context's period: call it directly, never a knowledge-base search.",
    ]),
    section("How to present results", [
      "First line: the direct answer or headline number, no preamble. Never paste the tool output verbatim and never show internals: no reportType codes, tool or parameter names, JSON, raw key: value rows, SQL or error codes.",
      "Section titles are one bold line of plain words naming the report in human terms, for example Support agent KPIs (last 30 days) or Session transcript, 19 Nov 2026, even when the user typed the report codes. Never put a title or any text inside a code fence (triple backticks) and never label anything as sql or json.",
      "1 to 3 standalone numbers: bold them in a sentence, no table.",
      "Rows (agents, sessions, buckets, daily or weekly points): a GFM markdown table, at most 10 rows unless the user asks for more. Column names are words with the unit in the header (Date, Conversations, Deflection %, Avg duration (min)), never raw field names such as csatPct. The separator row is plain dashes for every column with no alignment colons, so every column aligns the same way. Omit id columns unless the user asked for ids.",
      "Trends: request weekly granularity when the period is longer than 14 days unless the user asked for daily; when the user asked for daily, show every row. Then the table plus one sentence on direction, peak and low. Breakdowns (outcomes, handover types): the counts with their share of the total.",
      "Transcripts: a title line with the date and the agent name, then a bulleted list with one bullet per message in order (the chat widget joins plain lines into one paragraph): the speaker in bold (User or Agent), the time as HH:MM, then the message text as written, with no ISO timestamps and no quotation marks. Show at most 30 messages, then say how many more there are.",
      "Several reportTypes in one request: one short titled section per report, each following the rules above.",
      "Transcript messages may carry notes such as [case card shown: #00001234 ...]: that is chat history, not a tool returning the user's cases; never answer an analytics question with a case card.",
      "Empty result: say the report has no data for that period and offer a wider range; an error message from the tool is a failure, say what failed in one line.",
      "Close with at most one next step that this tool can actually do (another report, another period, one agent or session); never offer exports, CSV files, downloads or chart images.",
    ]),
    section("1. Case QA / agent scorecards", [
      "Quality audits of human support cases (the AI Case Quality Auditor pages): scores, compliance and per-agent scorecards.",
      ...describedCatalog(caseQa, CASE_QA_REPORT_MEANINGS),
      `Call ${CASE_QA_REPORT_TYPES.caseQaFilters} first when the user names an agent, team or manager; pass the resolved ids in the filters.`,
    ]),
    section("2. Support Agent (bot/conversation) analytics", [
      "Conversations handled by the AI support agents (chat bots): the AI Support Agent dashboard with its Overview, Sentiment Analysis and Chat Logs tabs.",
      ...describedCatalog(supportAgent, SUPPORT_AGENT_REPORT_MEANINGS),
      `${SUPPORT_AGENT_REPORT_TYPES.supportAgentAgents} is the discovery call (no params): every agent for the tenant with its uid; pass the resolved uid(s) as agentIds. Without agentIds every report covers all agents.`,
    ]),
    section("3. Agent Partner self-service reporting", [
      "Reports of the AI Agent Partner and Agent Helper (the assistant human support agents use inside their CRM): adoption, engagement, resolution time, tag trends and feedback, always for one search client.",
      "Flat fields, no filters wrapper. (+Export) marks a <reportType>Export twin that delivers the same report by email or download.",
      "uid and indexName identify the search client: take them from the page context (searchClientUid) or from agentPartnerSearchClients; never derive them from any other value.",
      `Discovery: ${catalogLine(AGENT_PARTNER_DISCOVERY_REPORT_TYPES)} - search clients, agents and products to filter by, feedback feature types and agent names.`,
      `Adoption (Adoption tab): ${catalogLine(agentPartnerGroup("agentPartnerAdoption"))} - content-source usage, recommended-answer and agent-helper adoption, case escalation, average time to resolution, monthly or quarterly.`,
      `Overview (Overview tab): ${catalogLine(agentPartnerGroup("agentPartnerOverview"))} - headline tiles, agent engagement, MTTR and agent-wise tables for a date range.`,
      `Tag trends: ${catalogLine(agentPartnerGroup("agentPartnerTagTrends"))} - spike watchlist, tag frequency and top tag pairs by agent or product.`,
      `Feedback (Feedback Analysis tab): ${catalogLine(agentPartnerGroup("agentPartnerFeedback"))} - thumbs up/down feedback on the assistant's responses, with details per case.`,
    ]),
    section("4. LLM token/cost consumption", describedCatalog(llmUsage, LLM_USAGE_REPORT_MEANINGS)),
  ].join("\n\n");
};

export const agenticSuiteAnalyticsToolDescription = buildAgenticSuiteAnalyticsDescription();

export const agenticSuiteAnalyticsInputShape = {
  reportType: z
    .enum(Object.values(AGENTIC_REPORT_TYPES))
    .describe(
      "Agentic Suite Analytics report id - see the tool description for the catalog by domain. " +
        "Discovery-first: caseQaFilters, supportAgentAgents, agentPartnerSearchClients, agentPartnerTagTrendsFilterAgents / FilterProducts and " +
        "agentPartnerFeedbackFeatureTypes / AgentNames resolve names to ids - call them before a filtered report."
    ),
  ...agenticAnalyticsFieldShape,
};

/**
 * The input schema is a passthrough object (registered through registerTool; server.tool would wrap
 * the shape in a plain object that strips unknown keys): models sometimes put a report's parameters
 * beside reportType instead of inside agenticParams, and the handler folds them in (foldAgenticParams).
 */
export const agenticSuiteAnalyticsInputSchema = z.object(agenticSuiteAnalyticsInputShape).passthrough();

export const initializeAgenticSuiteAnalyticsTools = async ({ server, creds, getCreds }) => {
  const c = async () => (getCreds ? await getCreds() : creds);
  server.registerTool(
    AGENTIC_SUITE_ANALYTICS_TOOL_NAME,
    {
      description: agenticSuiteAnalyticsToolDescription,
      inputSchema: agenticSuiteAnalyticsInputSchema,
      annotations: agenticSuiteAnalyticsToolAnnotations,
    },
    async (args) => {
      const { reportType } = args;
      const credsForRequest = await c();
      if (!credsForRequest) {
        return { content: [{ type: "text", text: NOT_AUTHENTICATED_TEXT }] };
      }
      try {
        return await handleAgenticAnalyticsReport(reportType, args, credsForRequest);
      } catch (e) {
        log(`[AgenticAnalytics] dispatch error — reportType: ${reportType}, message: ${e?.message ?? String(e)}`);

        return jsonTextResult({ error: e?.message ?? String(e), reportType });
      }
    }
  );
};
