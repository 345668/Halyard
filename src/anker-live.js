'use strict';
// Halyard on Anker, from the desktop (Anker docs/architecture/62, slice H7).
//
// Two independent things, both off until the person turns them on, both using the same device
// key as the call sync (nothing else leaves this machine: no audio, no screenshots, no provider keys):
//
//  1. "Anker AI" as a provider. The app keeps building its own prompts and asks for ONE completion;
//     the workspace's Anker answers it through its own AI, metered against the monthly allowance and
//     checked against the workspace's data policy. Nothing is stored on the Anker side by this.
//  2. Live sync. The words of the call (already transcribed here, locally) are sent to a Halyard
//     session in the workspace as they are said, so the call appears in the library and can be
//     followed along on another device. Ending the call makes the call record, drafts the notes
//     and runs the analysis on the server. The manual upload queue still exists for when
//     there is no connection.
//
// A failure here never reaches the copilot: sync problems are reported as state, and unsent
// words stay in memory (and in the capture buffer, so the manual upload still has them).

const ORIGIN = 'https://www.an-ker.de';
const MAX_BATCH = 50;
const MAX_QUEUE = 5000;           // turns held while the connection is down
const FLUSH_DELAY_MS = 400;

class LiveError extends Error { constructor(message, status, code) { super(message); this.status = status; this.code = code; } }
const transient = (e) => !e.status || e.status === 408 || e.status === 429 || e.status >= 500;

function createAnkerLive({ connection, flags = () => ({}), getMode = () => 'general', origin = ORIGIN, fetchImpl = fetch, setTimer = setTimeout, clearTimer = clearTimeout, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, onState = () => {}, informed = () => false }) {
  let session = null;            // { id } once created
  let t0 = 0;                    // the clock the segments' times are relative to
  let nextSeq = 0;
  let queue = [];                // { seq, channel, text, startedMs, endedMs }
  let timer = null, flushing = null, attempts = 0;
  let status = 'off', error = '', callId = null, sentCount = 0;
  let creating = null;

  const emit = () => { try { onState(publicState()); } catch { /* the UI must never break the sync */ } };
  function setStatus(next, message = '') { status = next; error = message; emit(); }
  function publicState() { return { status, error, pending: queue.length, sent: sentCount, sessionId: session ? session.id : null, callId }; }

  async function request(method, path, body, timeoutMs = 25000) {
    const c = connection();
    if (!c) throw new LiveError('Connect an Anker workspace first.', 0, 'no_connection');
    let response;
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new LiveError('Could not reach Anker.', 0, 'network'); }
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = response.status === 401 ? 'Reconnect Anker: this key expired, was revoked or lost workspace access.' : (json.error || `Anker answered ${response.status}.`);
      throw new LiveError(message, response.status, json.code);
    }
    return json;
  }

  // ── 1. the provider ──────────────────────────────────────────────────────
  const provider = {
    provider: 'anker',
    model: 'Anker AI',
    get ready() { return !!connection(); },
    configurationError: 'Connect your Anker workspace first (Settings → Anker).',
    /** Same shape as the other providers' stream(): one answer, delivered through onToken. */
    async stream({ system = '', turns = [], maxTokens, onToken = () => {}, action } = {}) {
      const text = turns.map((t) => (t && typeof t.text === 'string' ? t.text : '')).filter(Boolean).join('\n\n');
      if (!text.trim()) throw new Error('Nothing to ask.');
      const out = await request('POST', '/api/halyard/ai', { system, text, maxTokens, action }, 60000).catch((e) => { throw new Error(e.message); });
      const answer = String(out.text || '');
      if (answer) onToken(answer);
      return answer;
    },
  };

  // ── 2. live sync ─────────────────────────────────────────────────────────
  function enabled() { return !!connection() && flags().liveSync === true; }

  /** Called with every finished turn of the call. Cheap, never throws. */
  function push(turn) {
    try {
      if (!enabled() || !turn || typeof turn.text !== 'string' || !turn.text.trim()) return;
      if (status === 'stopped') return;
      if (!t0) t0 = (Number.isFinite(turn.ts) ? turn.ts : now()) - 1;
      const at = Math.max(0, (Number.isFinite(turn.ts) ? turn.ts : now()) - t0);
      queue.push({ seq: nextSeq++, channel: turn.channel === 'you' ? 'you' : 'them', text: turn.text.trim().slice(0, 4000), startedMs: Math.max(0, at - 1500), endedMs: at });
      if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
      if (status === 'off' || status === 'idle') setStatus('live'); else emit();
      schedule(FLUSH_DELAY_MS);
    } catch { /* never reaches the copilot */ }
  }
  function schedule(ms) { if (timer) return; timer = setTimer(() => { timer = null; void flush(); }, ms); if (timer && timer.unref) timer.unref(); }

  async function ensureSession() {
    if (session) return session;
    if (!creating) {
      creating = request('POST', '/api/halyard/sessions', { mode: getMode(), title: '', consentAttested: true, participantsInformed: informed() === true }).then((r) => {
        session = { id: r.session.id }; return session;
      }).finally(() => { creating = null; });
    }
    return creating;
  }
  function stop(e) {      // a refusal that retrying will not fix: allowance used, switched off, plan, ended, too long
    setStatus('stopped', e.message);
  }
  async function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      while (queue.length) {
        if (!enabled()) { setStatus('off'); return; }
        try {
          const s = await ensureSession();
          const batch = queue.slice(0, MAX_BATCH);
          await request('POST', `/api/halyard/sessions/${s.id}/segments`, { segments: batch });
          queue.splice(0, batch.length); sentCount += batch.length; attempts = 0;
          setStatus('live');
        } catch (e) {
          if (transient(e)) { attempts += 1; setStatus('retrying', e.message); schedule(Math.min(30000, 1000 * 2 ** Math.min(attempts, 5))); return; }
          stop(e); return;
        }
      }
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /** The call is over: send what is left, then ask Anker to write it up. Resolves with what was made. */
  async function end() {
    if (timer) { clearTimer(timer); timer = null; }
    if (!session && !queue.length) { reset(); return null; }
    try {
      for (let i = 0; i < 6 && queue.length && status !== 'stopped'; i++) { attempts = 0; await flush(); if (queue.length && status === 'retrying') await sleep(1000); }
      if (!session) { setStatus('stopped', error || 'The call could not be sent to Anker. Use the manual upload to keep it.'); return null; }
      if (queue.length) { setStatus('stopped', 'Some of the call could not be sent. Use the manual upload to keep all of it.'); return null; }
      const r = await request('POST', `/api/halyard/sessions/${session.id}/end`, {}, 120000);
      callId = r.callId || null;
      const done = { callId, notes: !!r.notes, analysis: !!r.analysis, proposals: r.proposals || 0, warnings: r.warnings || [] };
      reset(); setStatus('idle'); callId = done.callId; emit();
      return done;
    } catch (e) { setStatus('stopped', e.message); return null; }
  }
  function reset() { session = null; t0 = 0; nextSeq = 0; queue = []; attempts = 0; sentCount = 0; }

  /** The person's notes for the call, sent as their own version. Fire and forget. */
  async function putNotes(note) {
    if (!session) return false;
    const list = (v) => (Array.isArray(v) ? v : []);
    try {
      await request('PUT', `/api/halyard/sessions/${session.id}/notes`, { summary: note.summary || '', keyPoints: list(note.keyPoints), decisions: list(note.decisions), actionItems: list(note.actionItems), followUp: list(note.followUp), email: note.email || '' });
      return true;
    } catch { return false; }
  }

  return { provider, push, flush, end, putNotes, state: publicState, enabled, isActive: () => !!session };
}

module.exports = { createAnkerLive, LiveError, ORIGIN, MAX_BATCH };
