const test = require('node:test');
const assert = require('node:assert/strict');
const { createAnkerLive, MAX_BATCH } = require('../src/anker-live');

const CONN = { token: 'anker_call_' + 'a'.repeat(43), scope: { userId: 'u', orgId: 'o' } };
function harness(over = {}) {
  const calls = []; const states = []; const timers = []; let conn = CONN, flags = { liveSync: true }, now = 1_000_000;
  const routes = over.routes || {};
  const fetchImpl = async (url, init) => {
    const path = url.replace('https://www.an-ker.de', ''); const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body, auth: init.headers.Authorization });
    const r = (routes[`${init.method} ${path}`] || routes[path] || (() => ({})))(body, calls.length);
    if (r instanceof Error) throw r;
    const status = r.__status || 200; const payload = r.__status ? r.body : r;
    return { ok: status < 400, status, json: async () => payload };
  };
  const setTimer = (fn) => { const t = { fn, unref() {} }; timers.push(t); return t; };
  const live = createAnkerLive({ connection: () => conn, flags: () => flags, fetchImpl, setTimer, sleep: async () => {}, clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }, now: () => now, onState: (s) => states.push(s), getMode: () => 'vc-investor-call', informed: () => true, ...over.deps });
  return { live, calls, states, timers, setConn: (c) => { conn = c; }, setFlags: (f) => { flags = f; }, tick: async () => { const t = timers.shift(); if (t) { await t.fn(); await live.flush(); } } };
}
const OK_SESSION = { 'POST /api/halyard/sessions': () => ({ session: { id: 'sess-1' } }), 'POST /api/halyard/sessions/sess-1/segments': (b) => ({ results: b.segments.map((s) => ({ seq: s.seq, stored: true })) }) };

test('provider: one completion through the workspace, answer delivered through onToken, device key as the credential', async () => {
  const h = harness({ routes: { 'POST /api/halyard/ai': (b) => ({ text: 'Say: it converts in Q4.', model: 'm', echo: b }) } });
  let got = ''; const out = await h.live.provider.stream({ system: 'SYS', turns: [{ role: 'user', text: 'USER' }], maxTokens: 320, action: 'say', onToken: (t) => { got += t; } });
  assert.equal(out, 'Say: it converts in Q4.'); assert.equal(got, out);
  assert.deepEqual(h.calls[0], { method: 'POST', path: '/api/halyard/ai', body: { system: 'SYS', text: 'USER', maxTokens: 320, action: 'say' }, auth: `Bearer ${CONN.token}` });
  assert.equal(h.live.provider.ready, true); h.setConn(null); assert.equal(h.live.provider.ready, false);
});
test('provider: the server\'s plain refusals reach the person unchanged, and a lost key says to reconnect', async () => {
  const h = harness({ routes: { 'POST /api/halyard/ai': () => ({ __status: 402, body: { error: 'Your workspace has used this month\'s AI allowance.', code: 'allowance' } }) } });
  await assert.rejects(h.live.provider.stream({ turns: [{ text: 'x' }] }), /used this month's AI allowance/);
  const h2 = harness({ routes: { 'POST /api/halyard/ai': () => ({ __status: 401, body: {} }) } }); await assert.rejects(h2.live.provider.stream({ turns: [{ text: 'x' }] }), /Reconnect Anker/);
  await assert.rejects(harness().live.provider.stream({ turns: [] }), /Nothing to ask/);
  h.setConn(null); await assert.rejects(h.live.provider.stream({ turns: [{ text: 'x' }] }), /Connect an Anker workspace/);
});

test('sync is off until turned on, and off without a connection: nothing is queued, nothing is sent', async () => {
  const h = harness({ routes: OK_SESSION }); h.setFlags({}); h.live.push({ channel: 'you', text: 'hello there', ts: 1 }); assert.equal(h.timers.length, 0); assert.equal(h.live.state().pending, 0)
  h.setFlags({ liveSync: true }); h.setConn(null); h.live.push({ channel: 'you', text: 'hello there', ts: 1 }); assert.equal(h.live.state().pending, 0); assert.equal(h.calls.length, 0);
});
test('sync: the first words create the session (desktop consent, mode), then segments go in order with their times, and a repeat of the same turns is the server\'s to ignore', async () => {
  const h = harness({ routes: OK_SESSION });
  h.live.push({ channel: 'them', text: 'We closed the seed at five million dollars', ts: 5000 }); h.live.push({ channel: 'you', text: 'Great, when does the first LOI convert', ts: 9000 }); h.live.push({ channel: 'them', text: '  ', ts: 9500 });
  assert.equal(h.live.state().pending, 2); await h.tick();
  assert.deepEqual(h.calls[0].body, { mode: 'vc-investor-call', title: '', consentAttested: true, participantsInformed: true });
  const seg = h.calls[1].body.segments; assert.deepEqual(seg.map((s) => [s.seq, s.channel]), [[0, 'them'], [1, 'you']]); assert.equal(seg[0].endedMs, 1); assert.equal(seg[1].endedMs, 4001); assert.ok(seg[1].startedMs >= seg[0].endedMs - 1500);
  assert.equal(h.live.state().pending, 0); assert.equal(h.live.state().status, 'live'); assert.equal(h.live.state().sessionId, 'sess-1'); assert.equal(h.calls.filter((c) => c.path === '/api/halyard/sessions').length, 1);
});
test('sync: batches of at most 50; a network drop retries with a growing delay and loses nothing', async () => {
  let fail = 2; const sent = [];
  const h = harness({ routes: { ...OK_SESSION, 'POST /api/halyard/sessions/sess-1/segments': (b) => { if (fail-- > 0) return new Error('offline'); sent.push(...b.segments.map((s) => s.seq)); return {}; } } });
  for (let i = 0; i < 120; i++) h.live.push({ channel: 'them', text: `turn number ${i}`, ts: 1000 + i });
  await h.tick(); assert.equal(h.live.state().status, 'retrying'); assert.equal(h.live.state().pending, 120); assert.match(h.live.state().error, /Could not reach Anker/);
  await h.tick(); assert.equal(h.live.state().status, 'retrying'); await h.tick();
  assert.equal(h.live.state().pending, 0); assert.deepEqual(sent, Array.from({ length: 120 }, (_, i) => i)); assert.ok(h.calls.filter((c) => c.path.endsWith('/segments')).every((c) => c.body.segments.length <= MAX_BATCH));
});
test('sync: a refusal that retrying will not fix (allowance, switched off) stops the sync with the server\'s words and keeps the words for the manual upload', async () => {
  const h = harness({ routes: { ...OK_SESSION, 'POST /api/halyard/sessions/sess-1/segments': () => ({ __status: 403, body: { error: 'Halyard has been switched off. Your calls are still yours.', code: 'off' } }) } });
  h.live.push({ channel: 'you', text: 'hello there everyone', ts: 1 }); await h.tick();
  assert.equal(h.live.state().status, 'stopped'); assert.match(h.live.state().error, /switched off/); h.live.push({ channel: 'you', text: 'more words', ts: 2 }); assert.equal(h.live.state().pending, 1);   // nothing more is attempted; the turn stays held
  assert.equal(h.timers.length, 0);
});
test('end: sends what is left, asks Anker to write the call up, and reports what was made; the next call starts clean', async () => {
  const h = harness({ routes: { ...OK_SESSION, 'POST /api/halyard/sessions/sess-1/end': () => ({ callId: 'call-9', notes: true, analysis: true, proposals: 3, warnings: [] }) } });
  h.live.push({ channel: 'them', text: 'Our pipeline is five LOIs', ts: 10 });
  const r = await h.live.end(); assert.deepEqual(r, { callId: 'call-9', notes: true, analysis: true, proposals: 3, warnings: [] });
  assert.deepEqual(h.calls.map((c) => c.path), ['/api/halyard/sessions', '/api/halyard/sessions/sess-1/segments', '/api/halyard/sessions/sess-1/end']);
  assert.equal(h.live.isActive(), false); assert.equal(h.live.state().status, 'idle'); h.live.push({ channel: 'you', text: 'a brand new call', ts: 99 }); assert.equal(h.live.state().pending, 1);
  assert.equal(await harness({ routes: OK_SESSION }).live.end(), null);                // nothing was said: nothing to end
});
test('end: if the call could not all be sent it says so and does not pretend; the words are still in the capture for the manual upload', async () => {
  const h = harness({ routes: { ...OK_SESSION, 'POST /api/halyard/sessions/sess-1/segments': () => new Error('offline') } });
  h.live.push({ channel: 'them', text: 'important words that must not be lost', ts: 10 });
  const r = await h.live.end(); assert.equal(r, null); assert.equal(h.live.state().status, 'stopped'); assert.match(h.live.state().error, /manual upload/); assert.equal(h.live.state().pending, 1);
});
test('notes: the person\'s own notes go to the live session as their version; nothing is sent when there is no session', async () => {
  const h = harness({ routes: { ...OK_SESSION, 'PUT /api/halyard/sessions/sess-1/notes': () => ({}) } });
  assert.equal(await h.live.putNotes({ summary: 'x' }), false); assert.equal(h.calls.length, 0);
  h.live.push({ channel: 'you', text: 'hello there everyone', ts: 1 }); await h.tick();
  assert.equal(await h.live.putNotes({ summary: 'S', keyPoints: ['a'], decisions: 'bad', actionItems: ['b'], followUp: [], email: 'E', transcript: 'NOT SENT' }), true);
  assert.deepEqual(h.calls.at(-1).body, { summary: 'S', keyPoints: ['a'], decisions: [], actionItems: ['b'], followUp: [], email: 'E' });
});
