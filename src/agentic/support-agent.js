import { callSdk } from "./shared.js";

/** Bot/chatbot conversation analytics - Agentic Suite "Support Agent" domain. */
export const SUPPORT_AGENT_REPORT_TYPES = {
  supportAgentAgents: "supportAgentAgents",
  supportAgentKpis: "supportAgentKpis",
  supportAgentTrendsVolumeOutcome: "supportAgentTrendsVolumeOutcome",
  supportAgentTrendsDuration: "supportAgentTrendsDuration",
  supportAgentTrendsCsat: "supportAgentTrendsCsat",
  supportAgentOutcomeDistribution: "supportAgentOutcomeDistribution",
  supportAgentSankey: "supportAgentSankey",
  supportAgentSessions: "supportAgentSessions",
  supportAgentSessionTranscript: "supportAgentSessionTranscript",
  supportAgentSentimentOverview: "supportAgentSentimentOverview",
  supportAgentSentimentTrend: "supportAgentSentimentTrend",
};

/**
 * What each report returns, in the words of the Support Agent dashboard (Agentic Suite admin
 * panel: AI Support Agent → Overview / Sentiment Analysis / Chat Logs). Rendered into the tool
 * description next to the report id so the model can pick a report from the page it is on.
 */
export const SUPPORT_AGENT_REPORT_MEANINGS = {
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentAgents]:
    "discovery, no params: every support agent of the tenant with its uid",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentKpis]:
    "the Overview tiles for a period: Total Chats, Avg Chats per Session, Avg Messages per Chat, CSAT and the " +
    "outcome split (Contained, Handover, Abandoned, Unsuccessful) - the answer to any headline number question",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentTrendsVolumeOutcome]: "chats per bucket (day/week) split by outcome",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentTrendsDuration]:
    "average conversation duration and resolution duration per bucket",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentTrendsCsat]: "CSAT (stepwise and overall) and average interactions per bucket",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentOutcomeDistribution]: "share of each outcome over the period",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentSankey]: "conversation flow from start to outcome (the Overview sankey)",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentSessions]:
    "the Chat Logs table: one row per session with outcome, sentiment, feedback, duration and agent; " +
    "filter by outcome, sentiment (positive/neutral/negative), overall feedback stars or search text",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentSessionTranscript]:
    "every message of one session (sessionId from supportAgentSessions)",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentSentimentOverview]:
    "the Sentiment Analysis tab: 0-100 average score and positive/neutral/negative distribution",
  [SUPPORT_AGENT_REPORT_TYPES.supportAgentSentimentTrend]: "that positive/neutral/negative split per bucket",
};

export const supportAgentParamsDescription =
  '{"startDate"|"endDate"|"datePreset","granularity","agentIds"} for supportAgent trend/kpi/outcome/sankey/sentiment reportTypes ' +
  '(supportAgentSentimentOverview = 0-100 average score + positive/neutral/negative distribution, supportAgentSentimentTrend = that split per bucket) ' +
  '(when the user names an agent instead of giving its uid, call supportAgentAgents first - it takes no params and lists every agent for the tenant with its uid - then pass the resolved uid(s) as agentIds; do not ask the end user for a uid); ' +
  '{"outcome","sentiment","overallFeedback","search","conversationId","email","page","pageSize","sortBy","sortOrder", ...common} for supportAgentSessions - ' +
  'outcome: deflected | non_deflected | live_agent | case_created | negative_feedback | unsuccessful; sentiment: positive | neutral | negative; ' +
  'overallFeedback: 1-5 stars; several values of one filter = comma-separated ("neutral,negative"); filters combine with AND; ' +
  'sortBy: timestamp | duration | outcome (default timestamp desc); search matches conversation id or email; ' +
  'send only the filters the user asked for - never an empty string, never a value outside these lists; ' +
  '{"sessionId"} for supportAgentSessionTranscript';

export async function handleSupportAgentReport(reportType, p, suRestClient) {
  const R = SUPPORT_AGENT_REPORT_TYPES;
  const SupportAgent = suRestClient.SupportAgentAnalytics();

  switch (reportType) {
    case R.supportAgentAgents:
      return callSdk(reportType, SupportAgent.getAgents());
    case R.supportAgentKpis:
      return callSdk(reportType, SupportAgent.getKpis(p));
    case R.supportAgentTrendsVolumeOutcome:
      return callSdk(reportType, SupportAgent.getTrendsVolumeOutcome(p));
    case R.supportAgentTrendsDuration:
      return callSdk(reportType, SupportAgent.getTrendsDuration(p));
    case R.supportAgentTrendsCsat:
      return callSdk(reportType, SupportAgent.getTrendsCsat(p));
    case R.supportAgentOutcomeDistribution:
      return callSdk(reportType, SupportAgent.getOutcomeDistribution(p));
    case R.supportAgentSankey:
      return callSdk(reportType, SupportAgent.getSankey(p));
    case R.supportAgentSessions:
      return callSdk(reportType, SupportAgent.getSessions(p));
    case R.supportAgentSessionTranscript:
      return callSdk(reportType, SupportAgent.getSessionTranscript(p));
    // Sentiment Analysis tab (analytics 26-nov); su-sdk >= 2.1.8.
    case R.supportAgentSentimentOverview:
      return callSdk(reportType, SupportAgent.getSentimentOverview(p));
    case R.supportAgentSentimentTrend:
      return callSdk(reportType, SupportAgent.getSentimentTrend(p));
    default:
      return null;
  }
}
