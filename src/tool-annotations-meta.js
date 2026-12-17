/**
 * MCP tool annotations for SearchUnify MCP server (`server.tool` fourth argument).
 * `safeForAutomation` is an extension beyond the MCP spec’s four hints; hosts may ignore unknown keys.
 */

export const loginToolAnnotations = {
  title: "Login",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  safeForAutomation: false,
};

export const searchToolAnnotations = {
  title: "Search",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  safeForAutomation: false,
};

export const getFilterOptionsToolAnnotations = {
  title: "Get Filter Options",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  safeForAutomation: false,
};

export const getSearchClientsToolAnnotations = {
  title: "Get Search Clients",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  safeForAutomation: false,
};

/**
 * Single entrypoint for many POST analytics routes (read-only data; leadership CSV export not exposed).
 */
export const analyticsToolAnnotations = {
  title: "Analytics",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  safeForAutomation: false,
};

/**
 * Agentic Suite Analytics (Case QA, Support Agent, Agent Partner, LLM usage) — read-only reports
 * from agentic-suite-analytics via the admin-server gateway; token/API key must carry the
 * `AgenticAnalytics` scope. The `*Export` reportTypes only queue an export (email/download link).
 */
export const agenticSuiteAnalyticsToolAnnotations = {
  title: "Agentic Suite Analytics",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  safeForAutomation: false,
};

/** Orchestrated multi-call recipes (read-only; no leadership download APIs). */
export const executiveBusinessQueryToolAnnotations = {
  title: "Executive business query",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  safeForAutomation: false,
};

export const listCustomReportsToolAnnotations = {
  title: "List Custom Reports",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
  safeForAutomation: false,
};

export const runCustomReportToolAnnotations = {
  title: "Run Custom Report",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
  safeForAutomation: false,
};

export const getCustomReportFilterOptionsToolAnnotations = {
  title: "Get Custom Report Filter Options",
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
  safeForAutomation: false,
};
