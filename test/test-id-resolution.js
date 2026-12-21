import { describe, it, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  isUuid,
  toIdList,
  levenshtein,
  matchEntry,
  listFrom,
  resolveIds,
  withResolutionNote,
  memoized,
  clearIdResolutionMemo,
} from '../src/agentic/id-resolution.js';
import { handleSupportAgentReport } from '../src/agentic/support-agent.js';
import { handleAgentPartnerReport } from '../src/agentic/agent-partner.js';

// The feature7 incident (Dec-2026): the model duplicated a uuid group when copying the agent uid
// from the page context, and the analytics DB rejected it.
const REAL_UID = '763181fc-d114-4cd6-8458-6767d641be31';
const MANGLED_UID = '763181fc-d114-4cd6-8458-6767-6767d641be31';
const OTHER_UID = 'c0ffee00-1111-4222-8333-444455556666';

const AGENTS = [
  { id: REAL_UID, name: 'test20th', agentType: 1 },
  { id: OTHER_UID, name: 'Billing Bot', agentType: 1 },
];

const parse = (result) => JSON.parse(result.content[0].text);

const supportAgentClient = ({ report = 'getSessions', agents = AGENTS, reportValue = { status: true, data: { sessions: [] } } } = {}) => {
  const getAgents = mock.fn(() => Promise.resolve({ status: true, data: { agents } }));
  const method = mock.fn(() => Promise.resolve(reportValue));

  return { suRestClient: { SupportAgentAnalytics: () => ({ getAgents, [report]: method }) }, getAgents, method };
};

describe('id-resolution - primitives', () => {
  it('recognises uuids and rejects the mangled one', () => {
    assert.equal(isUuid(REAL_UID), true);
    assert.equal(isUuid(` ${REAL_UID.toUpperCase()} `), true);
    assert.equal(isUuid(MANGLED_UID), false);
    assert.equal(isUuid('test20th'), false);
    assert.equal(isUuid(undefined), false);
  });

  it('normalises comma strings and arrays into a trimmed list', () => {
    assert.deepEqual(toIdList(` ${REAL_UID}, ${OTHER_UID} `), [REAL_UID, OTHER_UID]);
    assert.deepEqual(toIdList([REAL_UID, '', null, ` ${OTHER_UID}`]), [REAL_UID, OTHER_UID]);
    assert.deepEqual(toIdList(undefined), []);
  });

  it('measures edit distance; a duplicated uuid group is 4 edits', () => {
    assert.equal(levenshtein('abc', 'abc'), 0);
    assert.equal(levenshtein('', 'abc'), 3);
    assert.equal(levenshtein('kitten', 'sitting'), 3);
    assert.equal(levenshtein(MANGLED_UID.replace(/-/g, ''), REAL_UID.replace(/-/g, '')), 4);
  });

  it('matches an exact id ignoring case and dashes, then a unique name, then the nearest id', () => {
    assert.equal(matchEntry(AGENTS, REAL_UID.toUpperCase().replace(/-/g, '')).matchedBy, 'id');
    assert.deepEqual(matchEntry(AGENTS, '  Test20th ').entry, AGENTS[0]);
    assert.equal(matchEntry(AGENTS, 'billing bot').matchedBy, 'name');
    const near = matchEntry(AGENTS, MANGLED_UID);
    assert.equal(near.matchedBy, 'nearest-id');
    assert.equal(near.entry.id, REAL_UID);
    assert.equal(near.distance, 4);
  });

  it('refuses a far-off id, an ambiguous name and an ambiguous nearest match', () => {
    assert.equal(matchEntry(AGENTS, '00000000-0000-0000-0000-000000000000'), null);
    const twins = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', name: 'Twin' },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', name: 'Twin' },
    ];
    assert.equal(matchEntry(twins, 'twin'), null);
    // Equidistant from both twins → no clear winner.
    assert.equal(matchEntry(twins, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3'), null);
    assert.equal(matchEntry(AGENTS, ''), null);
    assert.equal(matchEntry(null, REAL_UID), null);
  });

  it('finds the list in the SDK response shapes the APIs use', () => {
    assert.deepEqual(listFrom({ status: true, data: { agents: AGENTS } }, 'agents'), AGENTS);
    assert.deepEqual(listFrom({ status: true, data: AGENTS }, 'agents'), AGENTS);
    assert.deepEqual(listFrom({ status: true, data: { data: AGENTS } }, 'agents'), AGENTS);
    assert.deepEqual(listFrom({ status: true, data: { data: { agents: AGENTS } } }, 'agents'), AGENTS);
    assert.equal(listFrom({ status: false, message: 'nope' }, 'agents'), null);
    assert.equal(listFrom({ status: true, data: { total: 3 } }, 'agents'), null);
  });
});

describe('id-resolution - resolveIds', () => {
  it('does not fetch the list when every value is well-formed', async () => {
    const fetchEntries = mock.fn(() => Promise.resolve(AGENTS));
    const out = await resolveIds({ values: [REAL_UID, OTHER_UID], fetchEntries, isWellFormed: isUuid });

    assert.equal(fetchEntries.mock.callCount(), 0);
    assert.deepEqual(out, { ids: [REAL_UID, OTHER_UID], resolved: [], invalid: [], unverified: [], entries: null });
  });

  it('repairs a near-miss and a name, keeps good values, de-duplicates, and reports what changed', async () => {
    const fetchEntries = mock.fn(() => Promise.resolve(AGENTS));
    const out = await resolveIds({
      values: `${MANGLED_UID},Billing Bot,${REAL_UID}`,
      fetchEntries,
      isWellFormed: isUuid,
    });

    assert.equal(fetchEntries.mock.callCount(), 1);
    assert.deepEqual(out.ids, [REAL_UID, OTHER_UID]);
    assert.deepEqual(out.invalid, []);
    assert.deepEqual(out.resolved, [
      { given: MANGLED_UID, id: REAL_UID, name: 'test20th', matchedBy: 'nearest-id' },
      { given: 'Billing Bot', id: OTHER_UID, name: 'Billing Bot', matchedBy: 'name' },
    ]);
  });

  it('reports values nothing matches, with the list it checked against', async () => {
    const out = await resolveIds({ values: ['nobody'], fetchEntries: () => AGENTS, isWellFormed: isUuid });

    assert.deepEqual(out.invalid, ['nobody']);
    assert.deepEqual(out.entries, AGENTS);
  });

  it('marks values unverified (not invalid) when the list cannot be fetched', async () => {
    const out = await resolveIds({ values: [MANGLED_UID], fetchEntries: () => Promise.reject(new Error('down')), isWellFormed: isUuid });

    assert.deepEqual(out.invalid, []);
    assert.deepEqual(out.unverified, [MANGLED_UID]);
    assert.deepEqual(out.ids, [MANGLED_UID]);
  });

  it('prepends a note only when something was corrected', () => {
    const result = { content: [{ type: 'text', text: 'rows' }] };
    assert.equal(withResolutionNote(result, 'agentIds', []), result);
    const noted = withResolutionNote(result, 'agentIds', [{ given: 'x', id: 'y', name: 'z', matchedBy: 'name' }]);
    assert.equal(noted.content.length, 2);
    assert.equal(JSON.parse(noted.content[0].text).corrected[0].id, 'y');
    assert.equal(noted.content[1].text, 'rows');
  });

  it('memoizes a list per key until it expires, and never caches failures', async () => {
    clearIdResolutionMemo();
    const fetcher = mock.fn(() => Promise.resolve(AGENTS));
    assert.deepEqual(await memoized('k', 60_000, fetcher), AGENTS);
    assert.deepEqual(await memoized('k', 60_000, fetcher), AGENTS);
    assert.equal(fetcher.mock.callCount(), 1);
    await memoized('k2', 60_000, () => Promise.resolve(null));
    await memoized('k2', 60_000, fetcher);
    assert.equal(fetcher.mock.callCount(), 2);
    await memoized(null, 60_000, fetcher);
    assert.equal(fetcher.mock.callCount(), 3);
  });
});

describe('Support Agent reports - agentIds are checked before the report runs', () => {
  it('runs the report untouched for a well-formed uuid, without calling supportAgentAgents', async () => {
    const { suRestClient, getAgents, method } = supportAgentClient();
    const result = await handleSupportAgentReport('supportAgentSessions', { agentIds: [REAL_UID], sentiment: 'negative' }, suRestClient);

    assert.equal(getAgents.mock.callCount(), 0);
    assert.deepEqual(method.mock.calls[0].arguments[0], { agentIds: [REAL_UID], sentiment: 'negative' });
    assert.ok(!result.content[0].text.includes('corrected'));
  });

  it('repairs the feature7 mangled uid, runs the report with the real one, and says so first', async () => {
    const { suRestClient, getAgents, method } = supportAgentClient();
    const result = await handleSupportAgentReport(
      'supportAgentSessions',
      { agentIds: [MANGLED_UID], sentiment: 'negative', startDate: '2026-11-10', endDate: '2026-12-10', page: 1, pageSize: 10 },
      suRestClient
    );

    assert.equal(getAgents.mock.callCount(), 1);
    assert.equal(method.mock.callCount(), 1);
    assert.deepEqual(method.mock.calls[0].arguments[0].agentIds, [REAL_UID]);
    assert.equal(method.mock.calls[0].arguments[0].sentiment, 'negative');
    const note = parse(result);
    assert.equal(note.note, 'agentIds corrected before running the report');
    assert.deepEqual(note.corrected, [{ given: MANGLED_UID, id: REAL_UID, name: 'test20th', matchedBy: 'nearest-id' }]);
  });

  it('accepts an agent name where a uid was expected, as a comma string', async () => {
    const { suRestClient, method } = supportAgentClient({ report: 'getKpis', reportValue: { status: true, data: { total: 1 } } });
    await handleSupportAgentReport('supportAgentKpis', { agentIds: 'test20th, Billing Bot', datePreset: 'last30Days' }, suRestClient);

    assert.deepEqual(method.mock.calls[0].arguments[0].agentIds, [REAL_UID, OTHER_UID]);
  });

  it('returns invalid_agentIds with the agents to pick from, and does not run the report', async () => {
    const { suRestClient, method } = supportAgentClient();
    const result = await handleSupportAgentReport('supportAgentSessions', { agentIds: ['no such agent'] }, suRestClient);

    assert.equal(method.mock.callCount(), 0);
    const err = parse(result);
    assert.equal(err.error, 'invalid_agentIds');
    assert.equal(err.reportType, 'supportAgentSessions');
    assert.deepEqual(err.invalid, ['no such agent']);
    assert.deepEqual(err.choices, [
      { id: REAL_UID, name: 'test20th' },
      { id: OTHER_UID, name: 'Billing Bot' },
    ]);
    assert.match(err.hint, /Do not ask the user/);
  });

  it('returns invalid_agentIds without choices when the agents list cannot be fetched', async () => {
    const method = mock.fn(() => Promise.resolve({ status: true, data: {} }));
    const suRestClient = {
      SupportAgentAnalytics: () => ({ getAgents: () => Promise.reject(new Error('503')), getSessions: method }),
    };
    const result = await handleSupportAgentReport('supportAgentSessions', { agentIds: [MANGLED_UID] }, suRestClient);

    assert.equal(method.mock.callCount(), 0);
    const err = parse(result);
    assert.equal(err.error, 'invalid_agentIds');
    assert.equal(err.choices, undefined);
    assert.match(err.hint, /supportAgentAgents/);
  });

  it('leaves the agents list and transcript reports alone, and still returns null for foreign reportTypes', async () => {
    const { suRestClient, getAgents } = supportAgentClient({ report: 'getSessionTranscript' });
    await handleSupportAgentReport('supportAgentSessionTranscript', { sessionId: REAL_UID }, suRestClient);
    await handleSupportAgentReport('supportAgentAgents', {}, suRestClient);
    assert.equal(getAgents.mock.callCount(), 1); // only the agents report itself
    assert.equal(await handleSupportAgentReport('llmUsageDashboard', {}, suRestClient), null);
  });

  it('rejects a malformed sessionId / conversationId before it reaches the DB, with the way to get it right', async () => {
    const { suRestClient, method } = supportAgentClient({ report: 'getSessionTranscript' });
    const transcript = parse(await handleSupportAgentReport('supportAgentSessionTranscript', { sessionId: 'the most recent one' }, suRestClient));
    assert.equal(transcript.error, 'invalid_sessionId');
    assert.match(transcript.hint, /supportAgentSessions/);
    assert.equal(method.mock.callCount(), 0);

    const sessions = supportAgentClient();
    const conv = parse(await handleSupportAgentReport('supportAgentSessions', { conversationId: MANGLED_UID }, sessions.suRestClient));
    assert.equal(conv.error, 'invalid_conversationId');
    assert.equal(sessions.method.mock.callCount(), 0);
  });
});

describe('Agent Partner reports - uid is checked against the search clients', () => {
  const CLIENTS = [
    { uid: 'sc-alpha-0001', name: 'Alpha Desk', index_name: 'alpha' },
    { uid: 'sc-bravo-0002', name: 'Bravo Desk', index_name: 'bravo' },
  ];
  const partnerClient = (clients = CLIENTS) => {
    const getSearchClients = mock.fn(() => Promise.resolve({ status: true, data: clients }));
    const getOverviewTileData = mock.fn(() => Promise.resolve({ status: true, data: { tiles: [] } }));

    return { suRestClient: { AgentPartnerAnalytics: () => ({ getSearchClients, getOverviewTileData }) }, getSearchClients, getOverviewTileData };
  };

  beforeEach(() => clearIdResolutionMemo());

  it('passes an exact uid through and corrects a client name or near-miss uid, noting the change', async () => {
    const { suRestClient, getOverviewTileData } = partnerClient();
    await handleAgentPartnerReport('agentPartnerOverviewTileData', { uid: 'sc-alpha-0001', from: '2026-11-01', to: '2026-11-30' }, suRestClient);
    assert.equal(getOverviewTileData.mock.calls[0].arguments[0].uid, 'sc-alpha-0001');

    const result = await handleAgentPartnerReport('agentPartnerOverviewTileData', { uid: 'bravo desk' }, suRestClient);
    assert.equal(getOverviewTileData.mock.calls[1].arguments[0].uid, 'sc-bravo-0002');
    assert.equal(parse(result).note, 'uid corrected before running the report');

    await handleAgentPartnerReport('agentPartnerOverviewTileData', { uid: 'sc-alpha-001' }, suRestClient);
    assert.equal(getOverviewTileData.mock.calls[2].arguments[0].uid, 'sc-alpha-0001');
  });

  it('returns invalid_uid with the clients to pick from and skips the report for an unknown uid', async () => {
    const { suRestClient, getOverviewTileData } = partnerClient();
    const err = parse(await handleAgentPartnerReport('agentPartnerOverviewTileData', { uid: 'agentic-suite-analytics' }, suRestClient));

    assert.equal(err.error, 'invalid_uid');
    assert.deepEqual(err.choices, [
      { uid: 'sc-alpha-0001', name: 'Alpha Desk' },
      { uid: 'sc-bravo-0002', name: 'Bravo Desk' },
    ]);
    assert.equal(getOverviewTileData.mock.callCount(), 0);
  });

  it('runs the report as given when the search-client list cannot be fetched', async () => {
    const getOverviewTileData = mock.fn(() => Promise.resolve({ status: true, data: {} }));
    const suRestClient = {
      AgentPartnerAnalytics: () => ({ getSearchClients: () => Promise.reject(new Error('down')), getOverviewTileData }),
    };
    await handleAgentPartnerReport('agentPartnerOverviewTileData', { uid: 'sc-alpha-0001' }, suRestClient);

    assert.equal(getOverviewTileData.mock.calls[0].arguments[0].uid, 'sc-alpha-0001');
  });

  it('does not touch reports that take no uid, and the discovery report itself', async () => {
    const { suRestClient, getSearchClients } = partnerClient();
    await handleAgentPartnerReport('agentPartnerSearchClients', {}, suRestClient);
    assert.equal(getSearchClients.mock.callCount(), 1);
    assert.equal(await handleAgentPartnerReport('caseQaFilters', { uid: 'x' }, suRestClient), null);
  });
});
