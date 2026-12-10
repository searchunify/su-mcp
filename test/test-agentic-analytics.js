import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { jsonTextResult, callSdk, stripWidgetMarkup, sanitizeReportData } from '../src/agentic/shared.js';
import { CASE_QA_REPORT_TYPES, handleCaseQaReport } from '../src/agentic/case-qa.js';
import { SUPPORT_AGENT_REPORT_TYPES, handleSupportAgentReport } from '../src/agentic/support-agent.js';
import { AGENT_PARTNER_REPORT_TYPES, handleAgentPartnerReport } from '../src/agentic/agent-partner.js';
import { LLM_USAGE_REPORT_TYPES, handleLlmUsageReport } from '../src/agentic/llm-usage.js';
import {
  AGENTIC_REPORT_TYPES,
  AGENTIC_REPORT_TYPE_SET,
  agenticAnalyticsFieldShape,
  handleAgenticAnalyticsReport,
} from '../src/agentic/index.js';

// --- shared.js: jsonTextResult / callSdk ---

describe('agentic/shared.js - jsonTextResult', () => {
  it('should wrap an object as MCP text content', () => {
    const result = jsonTextResult({ error: 'x', reportType: 'y' });
    assert.equal(result.content[0].type, 'text');
    assert.ok(result.content[0].text.includes('"error": "x"'));
  });
});

describe('agentic/shared.js - callSdk', () => {
  it('should format successful responses via formatForClaude', async () => {
    const result = await callSdk('caseQaFilters', Promise.resolve({ status: true, data: [{ a: 1 }] }));
    assert.ok(result.content[0].text.includes('a: 1'));
  });

  it('should translate "You are not authorized" into a scope-specific message', async () => {
    const result = await callSdk(
      'caseQaFilters',
      Promise.resolve({
        status: false,
        message: { response: { data: { message: 'You are not authorized' } } },
      })
    );
    const parsed = JSON.parse(result.content[0].text);
    assert.match(parsed.error, /AgenticAnalytics/);
  });

  it('should surface other API error messages as-is', async () => {
    const result = await callSdk(
      'caseQaFilters',
      Promise.resolve({ status: false, message: { response: { data: { message: 'Some error occurred' } } } })
    );
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.error, 'Some error occurred');
  });

  it('should catch thrown/rejected errors from the SDK call', async () => {
    const result = await callSdk('caseQaFilters', Promise.reject(new Error('network fail')));
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.error, 'network fail');
  });

  it('should flag an empty response distinctly', async () => {
    const result = await callSdk('caseQaFilters', Promise.resolve({ status: true, data: null }));
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.error, 'empty_response');
  });
});

// --- Per-domain report type completeness ---

describe('Agentic Analytics report type counts', () => {
  it('should have 8 Case QA report types', () => {
    assert.equal(Object.keys(CASE_QA_REPORT_TYPES).length, 8);
  });

  it('should have 9 Support Agent report types', () => {
    assert.equal(Object.keys(SUPPORT_AGENT_REPORT_TYPES).length, 11);
  });

  it('should have 29 Agent Partner report types', () => {
    assert.equal(Object.keys(AGENT_PARTNER_REPORT_TYPES).length, 29);
  });

  it('should have 1 LLM Usage report type', () => {
    assert.equal(Object.keys(LLM_USAGE_REPORT_TYPES).length, 1);
  });

  it('should merge to 47 total in AGENTIC_REPORT_TYPES with no key collisions', () => {
    const domainTotal =
      Object.keys(CASE_QA_REPORT_TYPES).length +
      Object.keys(SUPPORT_AGENT_REPORT_TYPES).length +
      Object.keys(AGENT_PARTNER_REPORT_TYPES).length +
      Object.keys(LLM_USAGE_REPORT_TYPES).length;
    assert.equal(domainTotal, 49);
    assert.equal(Object.keys(AGENTIC_REPORT_TYPES).length, 49);
    assert.equal(AGENTIC_REPORT_TYPE_SET.size, 49);
  });

  it('should expose the agenticParams field in the shared field shape', () => {
    assert.ok(agenticAnalyticsFieldShape.agenticParams);
  });
});

// --- Per-domain dispatch ---

// Well-formed agent uids: agentIds are checked before a Support Agent report runs (id-resolution.js),
// so fixtures must look like real uids to pass straight through.
const AGENT_A = '763181fc-d114-4cd6-8458-6767d641be31';
const AGENT_B = 'c0ffee00-1111-4222-8333-444455556666';

function mockSuRestClient(domainAccessor, methodName, resolvedValue) {
  const method = mock.fn(() => Promise.resolve(resolvedValue));
  return { suRestClient: { [domainAccessor]: () => ({ [methodName]: method }) }, method };
}

describe('handleCaseQaReport dispatch', () => {
  it('should dispatch caseQaFilters to CaseQa().getCaseQaFilters', async () => {
    const { suRestClient, method } = mockSuRestClient('CaseQa', 'getCaseQaFilters', { status: true, data: { ok: 1 } });
    const result = await handleCaseQaReport('caseQaFilters', { teamId: 't1' }, suRestClient);
    assert.equal(method.mock.calls.length, 1);
    assert.deepEqual(method.mock.calls[0].arguments[0], { teamId: 't1' });
    assert.ok(result.content[0].text.includes('ok: 1'));
  });

  it('should return null for a reportType outside its domain', async () => {
    const { suRestClient } = mockSuRestClient('CaseQa', 'getCaseQaFilters', {});
    const result = await handleCaseQaReport('supportAgentAgents', {}, suRestClient);
    assert.equal(result, null);
  });

  it('myScoreCard should override a caller-supplied userEmail with the trusted identity (security fix)', async () => {
    const { suRestClient, method } = mockSuRestClient('CaseQa', 'getMyScoreCard', { status: true, data: {} });
    await handleCaseQaReport(
      'myScoreCard',
      { userEmail: 'attacker@evil.com', tenantId: 't1', uid: 'u1' },
      suRestClient,
      { email: 'real-caller@searchunify.com' }
    );
    assert.equal(method.mock.calls[0].arguments[0].userEmail, 'real-caller@searchunify.com');
  });

  it('myScoreCard should fall back to the caller-supplied userEmail when no trusted identity is available', async () => {
    const { suRestClient, method } = mockSuRestClient('CaseQa', 'getMyScoreCard', { status: true, data: {} });
    await handleCaseQaReport('myScoreCard', { userEmail: 'someone@searchunify.com', tenantId: 't1', uid: 'u1' }, suRestClient);
    assert.equal(method.mock.calls[0].arguments[0].userEmail, 'someone@searchunify.com');
  });
});

describe('handleSupportAgentReport dispatch', () => {
  it('should dispatch supportAgentSessionTranscript to getSessionTranscript', async () => {
    const { suRestClient, method } = mockSuRestClient('SupportAgentAnalytics', 'getSessionTranscript', {
      status: true,
      data: { messages: [] },
    });
    // A real uuid: sessionId is checked before the report runs (see test-id-resolution.js).
    const sessionId = '7f0c3e16-2196-48a4-b6e2-a5595c6b2744';
    await handleSupportAgentReport('supportAgentSessionTranscript', { sessionId }, suRestClient);
    assert.equal(method.mock.calls.length, 1);
    assert.deepEqual(method.mock.calls[0].arguments[0], { sessionId });
  });

  it('should return null for a reportType outside its domain', async () => {
    const { suRestClient } = mockSuRestClient('SupportAgentAnalytics', 'getAgents', {});
    const result = await handleSupportAgentReport('llmUsageDashboard', {}, suRestClient);
    assert.equal(result, null);
  });
});

describe('handleAgentPartnerReport dispatch', () => {
  it('should dispatch agentPartnerFeedbackExport to exportFeedbackReport', async () => {
    const { suRestClient, method } = mockSuRestClient('AgentPartnerAnalytics', 'exportFeedbackReport', {
      status: true,
      data: {},
    });
    await handleAgentPartnerReport('agentPartnerFeedbackExport', { filters: {} }, suRestClient);
    assert.equal(method.mock.calls.length, 1);
  });

  it('should return null for a reportType outside its domain', async () => {
    const { suRestClient } = mockSuRestClient('AgentPartnerAnalytics', 'getSearchClients', {});
    const result = await handleAgentPartnerReport('caseQaFilters', {}, suRestClient);
    assert.equal(result, null);
  });
});

describe('handleLlmUsageReport dispatch', () => {
  it('should dispatch llmUsageDashboard to getLlmUsageDashboard', async () => {
    const { suRestClient, method } = mockSuRestClient('LlmUsage', 'getLlmUsageDashboard', {
      status: true,
      data: { total: 1 },
    });
    await handleLlmUsageReport('llmUsageDashboard', { days: 7 }, suRestClient);
    assert.equal(method.mock.calls.length, 1);
    assert.deepEqual(method.mock.calls[0].arguments[0], { days: 7 });
  });

  it('should return null for a reportType outside its domain', async () => {
    const { suRestClient } = mockSuRestClient('LlmUsage', 'getLlmUsageDashboard', {});
    const result = await handleLlmUsageReport('caseQaFilters', {}, suRestClient);
    assert.equal(result, null);
  });
});

// --- Top-level aggregator ---

describe('handleAgenticAnalyticsReport (index.js aggregator)', () => {
  it('should return null for a reportType not in AGENTIC_REPORT_TYPE_SET (falls through to core)', async () => {
    const result = await handleAgenticAnalyticsReport('averageClickPosition', {}, { suRestClient: {} });
    assert.equal(result, null);
  });

  it('should route a known reportType to its domain handler with agenticParams unpacked', async () => {
    // handleCaseQaReport/handleSupportAgentReport/handleAgentPartnerReport are tried before
    // handleLlmUsageReport (see index.js's ?? chain), and each unconditionally calls its own
    // suRestClient.<Domain>() accessor before checking reportType - harmless with a real
    // SearchUnifyRestClient (always instantiates all four), so the mock needs all four too.
    const method = mock.fn(() => Promise.resolve({ status: true, data: { total: 42 } }));
    const suRestClient = {
      CaseQa: () => ({}),
      SupportAgentAnalytics: () => ({}),
      AgentPartnerAnalytics: () => ({}),
      LlmUsage: () => ({ getLlmUsageDashboard: method }),
    };
    const result = await handleAgenticAnalyticsReport(
      'llmUsageDashboard',
      { agenticParams: { days: 30 } },
      { suRestClient }
    );
    assert.equal(method.mock.calls.length, 1);
    assert.deepEqual(method.mock.calls[0].arguments[0], { days: 30 });
    assert.ok(result.content[0].text.includes('total: 42'));
  });

  it('should default agenticParams to {} when omitted', async () => {
    const method = mock.fn(() => Promise.resolve({ status: true, data: {} }));
    const suRestClient = { CaseQa: () => ({ getCqaInsights: method }) };
    await handleAgenticAnalyticsReport('caseQaInsights', {}, { suRestClient });
    assert.equal(method.mock.calls.length, 1);
  });

  it('folds parameters the model put beside reportType into the report call (flat and nested both work)', async () => {
    const method = mock.fn(() => Promise.resolve({ status: true, data: { totalChats: 19 } }));
    const suRestClient = {
      CaseQa: () => ({}),
      SupportAgentAnalytics: () => ({ getKpis: method }),
      AgentPartnerAnalytics: () => ({}),
      LlmUsage: () => ({}),
    };
    await handleAgenticAnalyticsReport(
      'supportAgentKpis',
      { reportType: 'supportAgentKpis', startDate: '2026-11-09', endDate: '2026-12-09', agentIds: [AGENT_A], userInfo: { email: 'x@y.z' } },
      { suRestClient }
    );
    assert.deepEqual(method.mock.calls[0].arguments[0], { startDate: '2026-11-09', endDate: '2026-12-09', agentIds: [AGENT_A] });

    await handleAgenticAnalyticsReport(
      'supportAgentKpis',
      { reportType: 'supportAgentKpis', agenticParams: { datePreset: 'last30Days' }, agentIds: [AGENT_B] },
      { suRestClient }
    );
    assert.deepEqual(method.mock.calls[1].arguments[0], { agentIds: [AGENT_B], datePreset: 'last30Days' });
  });

  it('drops placeholder filters (empty strings, null, empty arrays) before the SDK sees them', async () => {
    const method = mock.fn(() => Promise.resolve({ status: true, data: { sessions: [] } }));
    const suRestClient = {
      CaseQa: () => ({}),
      SupportAgentAnalytics: () => ({ getSessions: method }),
      AgentPartnerAnalytics: () => ({}),
      LlmUsage: () => ({}),
    };
    await handleAgenticAnalyticsReport(
      'supportAgentSessions',
      { agenticParams: { datePreset: 'last30Days', sentiment: 'neutral', outcome: '', search: '', agentIds: [], conversationId: null } },
      { suRestClient }
    );
    assert.deepEqual(method.mock.calls[0].arguments[0], { datePreset: 'last30Days', sentiment: 'neutral' });
    const { compactParams } = await import('../src/agentic/index.js');
    assert.deepEqual(compactParams({ a: ' ', b: 0, c: false, d: [], e: ['x'] }), { b: 0, c: false, e: ['x'] });
  });

  it('foldAgenticParams: explicit agenticParams win, reportType/userInfo never leak in', async () => {
    const { foldAgenticParams } = await import('../src/agentic/index.js');
    assert.deepEqual(foldAgenticParams({ reportType: 'x', userInfo: { email: 'e' } }), {});
    assert.deepEqual(foldAgenticParams({ reportType: 'x', agenticParams: { a: 1 }, a: 2, b: 3 }), { a: 1, b: 3 });
    assert.deepEqual(foldAgenticParams({ reportType: 'x', agenticParams: 'not-an-object', c: 4 }), { c: 4 });
    assert.deepEqual(foldAgenticParams(), {});
  });
});

// --- shared.js: widget markup sanitizer (regression: transcript case card hijacked the L1 answer) ---

const CASES_BLOCK =
  '<<SU_CASES>>{"type":"cases_list","heading":"Here are your cases:","source":"salesforce","cases":[' +
  '{"caseNumber":"00002637","title":"I am unable to authenticate on the Okta platform via OAuth","status":"New","priority":"Medium"},' +
  '{"caseNumber":"00002636","title":"I am unable to configure Salesforce content source","status":"New","priority":"High"}]}<<SU_CASES_END>>';

describe('agentic/shared.js - stripWidgetMarkup', () => {
  it('should turn a cases card block into a human note with numbers, titles and status', () => {
    const out = stripWidgetMarkup(`text: ${CASES_BLOCK}`);
    assert.equal(out.includes('<<SU_'), false);
    assert.equal(out, 'text: [case card shown: #00002637 "I am unable to authenticate on the Okta platform via OAuth" (New), #00002636 "I am unable to configure Salesforce content source" (New)]');
  });

  it('should cap the note at five cases and count the rest', () => {
    const cases = Array.from({ length: 7 }, (_, i) => ({ caseNumber: `0000${i}`, title: `t${i}` }));
    const out = stripWidgetMarkup(`<<SU_CASES>>${JSON.stringify({ cases })}<<SU_CASES_END>>`);
    assert.match(out, /#00004 "t4", \+2 more\]$/);
  });

  it('should fall back to a generic note on malformed JSON and handle unknown card kinds and stray markers', () => {
    assert.equal(stripWidgetMarkup('<<SU_CASES>>not json<<SU_CASES_END>>'), '[case card shown]');
    assert.equal(stripWidgetMarkup('a <<SU_LIVE_AGENT>>{}<<SU_LIVE_AGENT_END>> b'), 'a [live agent card shown] b');
    assert.equal(stripWidgetMarkup('x <<SU_CASES>> y <<SU_CASES_END>> z <<SU_FOO>>'), 'x [case card shown] z ');
  });
});

describe('agentic/shared.js - sanitizeReportData', () => {
  it('should return untouched data as the same reference when no markup is present', () => {
    const data = { messages: [{ role: 'user', text: 'hi' }], meta: { isEmpty: false } };
    assert.equal(sanitizeReportData(data), data);
  });

  it('should strip markup from nested strings and leave numbers/booleans alone', () => {
    const data = { messages: [{ role: 'agent', text: CASES_BLOCK, ts: 1 }], ok: true };
    const out = sanitizeReportData(data);
    assert.equal(out.messages[0].text.includes('<<SU_'), false);
    assert.match(out.messages[0].text, /#00002637/);
    assert.equal(out.messages[0].ts, 1);
    assert.equal(out.ok, true);
  });

  it('should be applied by callSdk so the model never sees raw card markup', async () => {
    const result = await callSdk(
      'supportAgentSessionTranscript',
      Promise.resolve({ status: true, data: [{ role: 'user', text: 'give me list of my recent cases' }, { role: 'agent', text: CASES_BLOCK }] })
    );
    const text = result.content[0].text;
    assert.equal(text.includes('<<SU_'), false);
    assert.match(text, /case card shown: #00002637/);
  });
});

// --- support-agent.js: sentiment reports (su-sdk >= 2.1.8) ---

describe('support-agent.js - sentiment reportTypes', () => {
  it('should be part of the agentic catalog (49 reportTypes)', () => {
    assert.ok(AGENTIC_REPORT_TYPE_SET.has('supportAgentSentimentOverview'));
    assert.ok(AGENTIC_REPORT_TYPE_SET.has('supportAgentSentimentTrend'));
    assert.equal(AGENTIC_REPORT_TYPE_SET.size, 49);
  });

  it('should dispatch to the SDK sentiment methods with the caller params', async () => {
    const getSentimentOverview = mock.fn(async () => ({ status: true, data: { averageScore: 49, sentiment: 'neutral' } }));
    const getSentimentTrend = mock.fn(async () => ({ status: true, data: [{ label: 'Nov 4 – 8', positive: 9 }] }));
    const suRestClient = { SupportAgentAnalytics: () => ({ getSentimentOverview, getSentimentTrend }) };

    const overview = await handleSupportAgentReport('supportAgentSentimentOverview', { datePreset: 'last30Days' }, suRestClient);
    assert.deepEqual(getSentimentOverview.mock.calls[0].arguments, [{ datePreset: 'last30Days' }]);
    assert.ok(overview.content[0].text.includes('averageScore: 49'));

    const trend = await handleSupportAgentReport('supportAgentSentimentTrend', { datePreset: 'last30Days', granularity: 'weekly' }, suRestClient);
    assert.deepEqual(getSentimentTrend.mock.calls[0].arguments, [{ datePreset: 'last30Days', granularity: 'weekly' }]);
    assert.ok(trend.content[0].text.includes('positive: 9'));
  });
});

// --- Module imports (ESM sanity) ---

describe('Module imports', () => {
  it('should import src/agentic/index.js without error', async () => {
    const mod = await import('../src/agentic/index.js');
    assert.equal(typeof mod.handleAgenticAnalyticsReport, 'function');
  });

  it('should import su-core-analytics.js (core analytics only, no agentic coupling) without error', async () => {
    const mod = await import('../src/su-core/su-core-analytics.js');
    assert.ok(mod.initializeAnalyticsTools);
  });

  it('should import src/agentic/agentic-analytics-tool.js without error', async () => {
    const mod = await import('../src/agentic/agentic-analytics-tool.js');
    assert.equal(typeof mod.initializeAgenticSuiteAnalyticsTools, 'function');
    assert.equal(mod.AGENTIC_SUITE_ANALYTICS_TOOL_NAME, 'agentic-suite-analytics');
  });
});

// --- agentic-suite-analytics tool: registration + schema ---

const registerBothTools = async (creds = { suRestClient: {} }) => {
  const { initializeAnalyticsTools } = await import('../src/su-core/su-core-analytics.js');
  const { initializeAgenticSuiteAnalyticsTools } = await import('../src/agentic/agentic-analytics-tool.js');
  const tools = {};
  const server = {
    tool: (name, description, schema, annotations, handler) => {
      tools[name] = { description, schema, annotations, handler };
    },
    // registerTool takes a built object schema; `schema` keeps the raw shape so field assertions read the same
    registerTool: (name, config, handler) => {
      tools[name] = {
        description: config.description,
        schema: config.inputSchema.shape,
        inputSchema: config.inputSchema,
        annotations: config.annotations,
        handler,
      };
    },
  };
  await initializeAnalyticsTools({ server, creds });
  await initializeAgenticSuiteAnalyticsTools({ server, creds });

  return tools;
};

describe('agentic-suite-analytics tool - registration', () => {
  it('keeps parameters the model puts beside reportType (passthrough input schema)', async () => {
    const tools = await registerBothTools();
    const parsed = tools['agentic-suite-analytics'].inputSchema.safeParse({
      reportType: 'supportAgentKpis', startDate: '2026-11-09', agentIds: ['a-1'],
    });
    assert.ok(parsed.success);
    assert.equal(parsed.data.startDate, '2026-11-09');
    assert.deepEqual(parsed.data.agentIds, ['a-1']);
    assert.ok(tools['agentic-suite-analytics'].description.includes('Example call: {"reportType": "supportAgentKpis"'));
  });

  it('should register as its own tool with only reportType / agenticParams / userInfo fields', async () => {
    const tools = await registerBothTools();
    const tool = tools['agentic-suite-analytics'];
    assert.ok(tool, 'agentic-suite-analytics must be registered');
    assert.deepEqual(Object.keys(tool.schema).sort(), ['agenticParams', 'reportType', 'userInfo']);
    assert.equal(tool.annotations.title, 'Agentic Suite Analytics');
    assert.equal(tool.annotations.readOnlyHint, true);
  });

  it('should accept exactly the agentic reportTypes and reject core analytics ones', async () => {
    const tools = await registerBothTools();
    const { reportType } = tools['agentic-suite-analytics'].schema;
    for (const value of AGENTIC_REPORT_TYPE_SET) {
      assert.ok(reportType.safeParse(value).success, `${value} should be accepted`);
    }
    assert.equal(reportType.safeParse('tileDataContent').success, false);
    assert.equal(reportType.safeParse('leadershipAssistedSelfSolveVolume').success, false);
  });

  it('should keep the core analytics tool free of agentic reportTypes and agenticParams', async () => {
    const tools = await registerBothTools();
    const { schema } = tools.analytics;
    assert.equal('agenticParams' in schema, false);
    for (const value of AGENTIC_REPORT_TYPE_SET) {
      assert.equal(schema.reportType.safeParse(value).success, false, `${value} must not be on analytics`);
    }
    assert.ok(schema.reportType.safeParse('tileDataContent').success);
  });

  it('should require count on the core analytics tool again (only agentic reportTypes had no use for it)', async () => {
    const tools = await registerBothTools();
    assert.equal(tools.analytics.schema.count.safeParse(undefined).success, false);
    assert.ok(tools.analytics.schema.count.safeParse(10).success);
  });
});

describe('agentic-suite-analytics tool - formatted descriptions', () => {
  it('should render the agentic catalog as markdown sections and cover every reportType', async () => {
    const tools = await registerBothTools();
    const { description } = tools['agentic-suite-analytics'];
    for (const heading of [
      'How to call',
      'Which reports for which admin-panel page',
      'How to present results',
      '1. Case QA / agent scorecards',
      '2. Support Agent (bot/conversation) analytics',
      '3. Agent Partner self-service reporting',
      '4. LLM token/cost consumption',
    ]) {
      assert.ok(description.includes(`\n\n${heading}\n`), `missing section ${heading}`);
    }
    // The admin panel's page context (product / tab) must be explained as page hints, never ids,
    // and every Support Agent report must carry its meaning so a tile question maps to a report.
    assert.match(description, /product AI Support Agent = section 2\. tab overview = .*supportAgentKpis/);
    assert.match(description, /never pass source, product or tab as uid/);
    assert.match(description, /supportAgentKpis - the Overview tiles .*Total Chats/);
    assert.match(description, /supportAgentSentimentOverview - the Sentiment Analysis tab/);
    assert.match(description, /product AI Case Quality Auditor = section 1/);
    assert.match(description, /product AI Agent Partner = section 3/);
    assert.ok(description.split('\n').filter((l) => l.startsWith('  • ')).length >= 10, 'bullets expected');
    assert.equal(description.includes('**'), false, 'no markdown bold - admin UIs render the text verbatim');
    assert.equal(description.includes('`'), false, 'no backticks - admin UIs render the text verbatim');
    for (const value of AGENTIC_REPORT_TYPE_SET) {
      const base = value.replace(/Export$/, '');
      const listed = description.includes(value) || (value !== base && description.includes(`${base} (+Export)`));
      assert.ok(listed, `${value} missing from the description catalog`);
    }
    assert.match(description, /AgenticAnalytics/);
    assert.match(description, /core analytics tool/);
  });

  it('should format the core analytics description as sections and point agentic questions at the new tool', async () => {
    const tools = await registerBothTools();
    const { description } = tools.analytics;
    for (const heading of ['1. Raw APIs', '2. Conversions tab', '3. Content Gap tab', '4. Overview tab', '5. Disambiguation', '6. Leadership dashboard', '7. Executive orchestrations', '8. Scope']) {
      assert.ok(description.includes(`\n\n${heading}`), `missing section ${heading}`);
    }
    assert.equal(description.includes('**'), false, 'no markdown bold');
    assert.match(description, /agentic-suite-analytics/);
    assert.equal(description.includes('caseQaFilters'), false);
  });

  it('should format agenticParams field description per domain', async () => {
    const tools = await registerBothTools();
    const fieldDescription = tools['agentic-suite-analytics'].schema.agenticParams.description;
    for (const line of ['  • Case QA / scorecards:', '  • Support Agent:', '  • Agent Partner:', '  • LLM usage:']) {
      assert.ok(fieldDescription.includes(`\n${line}`), `missing ${line}`);
    }
  });
});

// --- agentic-suite-analytics tool: handler behaviour ---

describe('agentic-suite-analytics tool - handler', () => {
  it('should nudge to the login tool when there are no creds', async () => {
    const { initializeAgenticSuiteAnalyticsTools } = await import('../src/agentic/agentic-analytics-tool.js');
    let handler;
    const server = { registerTool: (_n, _config, h) => { handler = h; } };
    await initializeAgenticSuiteAnalyticsTools({ server, creds: null });
    const result = await handler({ reportType: 'supportAgentAgents' });
    assert.match(result.content[0].text, /login/);
  });

  it('should resolve creds per request via getCreds and dispatch to the domain handler', async () => {
    const { initializeAgenticSuiteAnalyticsTools } = await import('../src/agentic/agentic-analytics-tool.js');
    const getAgents = mock.fn(async () => ({ status: true, data: [{ id: 'a1', name: 'Bot' }] }));
    const creds = {
      suRestClient: {
        CaseQa: () => ({}),
        SupportAgentAnalytics: () => ({ getAgents }),
        AgentPartnerAnalytics: () => ({}),
        LlmUsage: () => ({}),
      },
    };
    let handler;
    const server = { registerTool: (_n, _config, h) => { handler = h; } };
    await initializeAgenticSuiteAnalyticsTools({ server, creds: null, getCreds: async () => creds });
    const result = await handler({ reportType: 'supportAgentAgents', agenticParams: {} });
    assert.equal(getAgents.mock.calls.length, 1);
    assert.ok(result.content[0].text.includes('Bot'));
  });

  it('should catch a synchronous throw from the SDK (e.g. Joi validation) and return {error, reportType}, not propagate', async () => {
    const { initializeAgenticSuiteAnalyticsTools } = await import('../src/agentic/agentic-analytics-tool.js');
    let handler;
    const server = { registerTool: (_n, _config, h) => { handler = h; } };
    // handleAgenticAnalyticsReport's ??-chain calls every domain's suRestClient.<Domain>()
    // accessor unconditionally before checking reportType (see the aggregator test above),
    // so all four must be present even though only CaseQa's method is expected to be invoked.
    const creds = {
      suRestClient: {
        CaseQa: () => ({
          getCaseQaDetail: () => {
            throw new Error('"analyticsId" is required');
          },
        }),
        SupportAgentAnalytics: () => ({}),
        AgentPartnerAnalytics: () => ({}),
        LlmUsage: () => ({}),
      },
    };
    await initializeAgenticSuiteAnalyticsTools({ server, creds });
    const result = await handler({ reportType: 'caseQaDetail', agenticParams: { caseId: 'c1', uid: 'u1' } });
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.reportType, 'caseQaDetail');
    assert.match(parsed.error, /analyticsId/);
  });
});
