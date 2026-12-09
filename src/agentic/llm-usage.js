import { callSdk } from "./shared.js";

/** LLM token/cost consumption dashboard - Agentic Suite Analytics. */
export const LLM_USAGE_REPORT_TYPES = {
  llmUsageDashboard: "llmUsageDashboard",
};

/** What the report returns; rendered into the tool description next to the report id. */
export const LLM_USAGE_REPORT_MEANINGS = {
  [LLM_USAGE_REPORT_TYPES.llmUsageDashboard]:
    "token and cost consumption for a period, by model, provider and agent (the LLM usage dashboard)",
};

export const llmUsageParamsDescription =
  '{"range"|"startDate"/"endDate"|"days","model","provider","agentName","metric"} for llmUsageDashboard';

export async function handleLlmUsageReport(reportType, p, suRestClient) {
  const R = LLM_USAGE_REPORT_TYPES;

  switch (reportType) {
    case R.llmUsageDashboard:
      return callSdk(reportType, suRestClient.LlmUsage().getLlmUsageDashboard(p));
    default:
      return null;
  }
}
