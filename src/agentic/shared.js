import { formatForClaude, jsonTextResult } from "../utils.js";
import { log } from "../logger.js";

export { jsonTextResult };

/**
 * Trusted end-user email for identity-bound reportTypes (myScoreCard/myScoreCardDetails) - the
 * same server-injected `userInfo` the `search`/`get-filter-options` tools use (forwarded by the
 * agentic-suite connector from a validated JWT/zemail, not an LLM argument), else the
 * connection's own configured email. Callers of resolveTrustedEmail must let this value win
 * over any caller-supplied identity field when present - never let agenticParams override it.
 */
export function resolveTrustedEmail(userInfo, credsForRequest) {
  const injected = userInfo && typeof userInfo === "object" ? userInfo.email : undefined;
  return injected || credsForRequest?.config?.email || undefined;
}

/**
 * Chat-widget card markup as stored in bot messages: `<<SU_CASES>>{json}<<SU_CASES_END>>` (and any
 * future `<<SU_<KIND>>>…<<SU_<KIND>_END>>` card). Session transcripts and case details return these
 * raw, and an LLM reading "a tool returned the user's cases" would re-emit the card instead of the
 * analytics answer (seen live with the L1 agent's mandatory case-card rule), so report data is
 * sanitized before it is formatted for the model: the block becomes a short human note that keeps
 * the facts (case numbers, titles, status) and drops the markup.
 */
const SU_CARD_BLOCK = /<<SU_([A-Z0-9_]+)>>([\s\S]*?)<<SU_\1_END>>/g;
const SU_STRAY_MARKER = /<<SU_[A-Z0-9_]+(?:_END)?>>/g;
const CARD_ITEMS_SHOWN = 5;

const describeCardBlock = (kind, body) => {
  if (kind === "CASES") {
    try {
      const cases = JSON.parse(body)?.cases;
      const list = Array.isArray(cases) ? cases : [];
      const items = list.slice(0, CARD_ITEMS_SHOWN).map((c) => {
        const number = c?.caseNumber ? `#${c.caseNumber}` : "case";
        const title = c?.title ? ` "${String(c.title).slice(0, 80)}"` : "";
        const status = c?.status ? ` (${c.status})` : "";

        return `${number}${title}${status}`;
      });
      const more = list.length > CARD_ITEMS_SHOWN ? `, +${list.length - CARD_ITEMS_SHOWN} more` : "";

      return items.length ? `[case card shown: ${items.join(", ")}${more}]` : "[case card shown]";
    } catch {
      return "[case card shown]";
    }
  }

  return `[${kind.toLowerCase().replace(/_/g, " ")} card shown]`;
};

/** Replaces every widget card block in a string with its human note and drops stray markers. */
export const stripWidgetMarkup = (text) =>
  text.replace(SU_CARD_BLOCK, (_match, kind, body) => describeCardBlock(kind, body)).replace(SU_STRAY_MARKER, "");

const isPlainObject = (v) => v !== null && typeof v === "object" && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

const walk = (value) => {
  if (typeof value === "string") return value.includes("<<SU_") ? stripWidgetMarkup(value) : value;
  if (Array.isArray(value)) return value.map(walk);
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));

  return value;
};

/** Deep-walks report data and strips widget markup from every string; untouched data is returned as-is. */
export const sanitizeReportData = (data) => {
  let serialized;
  try {
    serialized = JSON.stringify(data);
  } catch {
    return data;
  }
  if (typeof serialized !== "string" || !serialized.includes("<<SU_")) return data;

  return walk(data);
};

/** Same conventions as su-core-analytics.js: SDK Response(false, error) on failure, formatForClaude(sanitized data) on success. */
export async function callSdk(reportType, sdkCallPromise) {
  let response;
  try {
    response = await sdkCallPromise;
  } catch (e) {
    log(`[AgenticAnalytics] SDK error — reportType: ${reportType}, message: ${e?.message ?? String(e)}`);

    return jsonTextResult({ error: e?.message ?? String(e), reportType });
  }

  if (response?.status === false) {
    let errMsg =
      response.message?.response?.data?.message || response.message?.message || JSON.stringify(response.message);
    if (errMsg === "You are not authorized") {
      errMsg =
        'You are not authorized: this report type requires a token/API-key scoped "AgenticAnalytics" ' +
        "(the current credential does not have that scope).";
    }
    log(`[AgenticAnalytics] API error — reportType: ${reportType}, message: ${errMsg}`);

    return jsonTextResult({ error: errMsg, reportType });
  }

  if (response?.data === undefined || response?.data === null) {
    log(`[AgenticAnalytics] empty response — reportType: ${reportType}`);

    return jsonTextResult({ error: "empty_response", reportType });
  }

  log(`[AgenticAnalytics] ${reportType} completed successfully`);

  return formatForClaude(sanitizeReportData(response.data));
}
