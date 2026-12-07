import { z } from "zod";
import { log } from "../logger.js";
import { agenticSuiteAnalyticsToolAnnotations } from "../tool-annotations-meta.js";
import { AGENTIC_REPORT_TYPES, agenticAnalyticsFieldShape, handleAgenticAnalyticsReport } from "./index.js";
import { jsonTextResult } from "./shared.js";
import { CASE_QA_REPORT_TYPES } from "./case-qa.js";
import { SUPPORT_AGENT_REPORT_TYPES } from "./support-agent.js";
import { AGENT_PARTNER_REPORT_TYPES } from "./agent-partner.js";
import { LLM_USAGE_REPORT_TYPES } from "./llm-usage.js";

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
      catalogLine(caseQa),
      `${CASE_QA_REPORT_TYPES.caseQaFilters} is the discovery call (no params): the tenant's aiAgentUid / teamId / managerEmail values. ${CASE_QA_REPORT_TYPES.myScoreCard} / ${CASE_QA_REPORT_TYPES.myScoreCardDetails} are bound to the caller's own identity.`,
    ]),
    section("2. Support Agent (bot/conversation) analytics", [
      catalogLine(supportAgent),
      `${SUPPORT_AGENT_REPORT_TYPES.supportAgentAgents} is the discovery call (no params): every agent for the tenant with its uid; pass the resolved uid(s) as agentIds.`,
    ]),
    section("3. Agent Partner self-service reporting", [
      "Flat fields, no filters wrapper. (+Export) marks a <reportType>Export twin that delivers the same report by email or download.",
      `Discovery: ${catalogLine(AGENT_PARTNER_DISCOVERY_REPORT_TYPES)}`,
      `Adoption: ${catalogLine(agentPartnerGroup("agentPartnerAdoption"))}`,
      `Overview: ${catalogLine(agentPartnerGroup("agentPartnerOverview"))}`,
      `Tag trends: ${catalogLine(agentPartnerGroup("agentPartnerTagTrends"))}`,
      `Feedback: ${catalogLine(agentPartnerGroup("agentPartnerFeedback"))}`,
    ]),
    section("4. LLM token/cost consumption", [catalogLine(llmUsage)]),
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

export const initializeAgenticSuiteAnalyticsTools = async ({ server, creds, getCreds }) => {
  const c = async () => (getCreds ? await getCreds() : creds);
  server.tool(
    AGENTIC_SUITE_ANALYTICS_TOOL_NAME,
    agenticSuiteAnalyticsToolDescription,
    agenticSuiteAnalyticsInputShape,
    agenticSuiteAnalyticsToolAnnotations,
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
