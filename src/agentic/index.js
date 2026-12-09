import { z } from "zod";
import { jsonTextResult, resolveTrustedEmail } from "./shared.js";
import { CASE_QA_REPORT_TYPES, caseQaParamsDescription, handleCaseQaReport } from "./case-qa.js";
import { SUPPORT_AGENT_REPORT_TYPES, supportAgentParamsDescription, handleSupportAgentReport } from "./support-agent.js";
import { AGENT_PARTNER_REPORT_TYPES, agentPartnerParamsDescription, handleAgentPartnerReport } from "./agent-partner.js";
import { LLM_USAGE_REPORT_TYPES, llmUsageParamsDescription, handleLlmUsageReport } from "./llm-usage.js";

/**
 * Agentic Suite Analytics report types, exposed by the dedicated `agentic-suite-analytics` MCP
 * tool (see ./agentic-analytics-tool.js) - separate from the core `analytics` tool because they
 * hit a different service (agentic-suite-analytics via the admin-server gateway), need a
 * different credential scope (`AgenticAnalytics`) and have no use for the core tool's flat
 * startDate/endDate/count fields.
 *
 * The MCP SDK registers `server.tool()` with a flat `.shape` only - Zod discriminated unions /
 * refinements on a composed schema are not applied by the SDK (see su-core-analytics.js), so
 * these report types cannot get their own strongly-typed parameter branch the way a
 * z.discriminatedUnion would allow. Rather than add ~40 top-level fields to a flat shape, all
 * agentic-analytics-specific parameters travel in one object field, `agenticParams` - the caller
 * passes whatever that reportType needs as a JSON object.
 *
 * This is the ONLY file agentic-analytics-tool.js dispatches through - everything agentic-specific
 * (enum values, field shape, dispatch) lives here and in the domain files, not in su-core/.
 */
export const AGENTIC_REPORT_TYPES = {
  ...CASE_QA_REPORT_TYPES,
  ...SUPPORT_AGENT_REPORT_TYPES,
  ...AGENT_PARTNER_REPORT_TYPES,
  ...LLM_USAGE_REPORT_TYPES,
};

export const AGENTIC_REPORT_TYPE_SET = new Set(Object.values(AGENTIC_REPORT_TYPES));

export const agenticAnalyticsFieldShape = {
  agenticParams: z
    .record(z.any())
    .optional()
    .describe(
      [
        "Parameters for the selected reportType, as one flat JSON object matching su-sdk-js's method signature for that report. Fields per domain:",
        `  • Case QA / scorecards: ${caseQaParamsDescription}.`,
        `  • Support Agent: ${supportAgentParamsDescription}.`,
        `  • Agent Partner: ${agentPartnerParamsDescription}.`,
        `  • LLM usage: ${llmUsageParamsDescription}.`,
      ].join("\n")
    ),
  userInfo: z
    .object({})
    .passthrough()
    .optional()
    .describe(
      "Server-injected end-user identity (same field as the search tool's userInfo; NOT an LLM argument, do not populate from user input). " +
        "Used to bind myScoreCard/myScoreCardDetails to the actual caller instead of a caller-supplied userEmail."
    ),
};

/** Dispatches the agentic-analytics reportTypes to the domain handler that owns them. Returns null for unknown reportTypes (caller falls through to the core switch). */
/** Tool arguments that are not report parameters. */
const NON_PARAM_ARGS = new Set(["reportType", "agenticParams", "userInfo"]);

/**
 * The report's parameters: `agenticParams`, plus any other top-level argument the model put beside
 * reportType instead of inside it (the tool's input schema is passthrough so they survive). An
 * explicit agenticParams field wins over a top-level one of the same name.
 */
export const foldAgenticParams = (args = {}) => {
  const given = args.agenticParams && typeof args.agenticParams === "object" && !Array.isArray(args.agenticParams)
    ? args.agenticParams
    : {};
  const stray = Object.fromEntries(
    Object.entries(args).filter(([key, value]) => !NON_PARAM_ARGS.has(key) && value !== undefined)
  );

  return compactParams({ ...stray, ...given });
};

/**
 * Drops parameters a model sends as placeholders - undefined, null, "" or [] - so an unused filter
 * never reaches the SDK (whose schemas reject empty strings) and a report runs unfiltered instead.
 */
export const compactParams = (params = {}) =>
  Object.fromEntries(
    Object.entries(params).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (typeof value === "string") return value.trim() !== "";
      if (Array.isArray(value)) return value.length > 0;
      return true;
    })
  );

export async function handleAgenticAnalyticsReport(reportType, args, credsForRequest) {
  if (!AGENTIC_REPORT_TYPE_SET.has(reportType)) {
    return null;
  }

  const p = foldAgenticParams(args);
  const { suRestClient } = credsForRequest;
  const identity = { email: resolveTrustedEmail(args.userInfo, credsForRequest) };

  const result =
    (await handleCaseQaReport(reportType, p, suRestClient, identity)) ??
    (await handleSupportAgentReport(reportType, p, suRestClient)) ??
    (await handleAgentPartnerReport(reportType, p, suRestClient)) ??
    (await handleLlmUsageReport(reportType, p, suRestClient));

  return result ?? jsonTextResult({ error: "no_handler_for_reportType", reportType });
}
