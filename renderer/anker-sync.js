(() => {
  const $ = id => document.getElementById(id);
  let busy = false;
  /**
   * Electron wraps anything thrown in a main-process handler as
   *   Error invoking remote method 'anker:ask': Error: <the real message>
   * and that prefix was reaching the user verbatim. The messages themselves
   * are written to be read by a person, so only the wrapper has to go.
   */
  function clean(error) {
    const raw = error?.message || '';
    return raw.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '') || '';
  }
  function render(state) {
    $('anker-connection').textContent = state.connection ? `${state.connection.workspace} · ${state.connection.persona} · Account ${state.connection.userId}` : 'Not connected';
    // The checkbox mirrors what is actually stored, not what was last clicked.
    const toggle = $('anker-live-assist');
    if (toggle) toggle.checked = state.liveAssist === true;
    // Offering "Ask Anker" while disconnected or opted out would be a button
    // whose only outcome is an error, so it is not shown at all.
    const sync = $('anker-live-sync');
    if (sync) sync.checked = state.liveSync === true;
    const ask = $('anker-ask-btn');
    if (ask) ask.classList.toggle('hidden', !(state.connection && state.liveAssist));
    const list = $('anker-queue-list');
    list.replaceChildren();
    for (const item of state.queue) {
      const row = document.createElement('div');
      const label = document.createElement('p');
      label.textContent = `${item.title} · ${item.characters} characters · ${item.status}${item.error ? ` · ${item.error}` : ''}${item.retryAt > Date.now() ? ' · Wait briefly before retrying' : ''}`;
      const remove = document.createElement('button');
      remove.textContent = 'Remove local queued copy';
      remove.onclick = () => run(() => window.halyard.ankerRemove(item.id));
      row.append(label, remove); list.append(row);
    }
    if (!state.queue.length) list.textContent = 'No queued calls. Confirmed uploads are removed from this queue.';
  }
  async function run(action, message) {
    if (busy) return;
    busy = true;
    const buttons = [...document.querySelectorAll('[data-pane="anker"] button')];
    buttons.forEach(button => { button.disabled = true; });
    $('anker-status').textContent = 'Working…';
    try { const state = await action(); if (state?.queue) render(state); $('anker-status').textContent = message || 'Connection status updated.'; }
    catch (error) { $('anker-status').textContent = clean(error) || 'Anker operation failed. Your queue is retained.'; try { render(await window.halyard.ankerStatus()); } catch {} }
    finally { busy = false; document.querySelectorAll('[data-pane="anker"] button').forEach(button => { button.disabled = false; }); }
  }
  $('anker-connect').onclick = () => run(async () => { const key = $('anker-key').value.trim(); $('anker-key').value = ''; return window.halyard.ankerConnect(key); }, 'Connected. Check the workspace above before queueing a call.');
  $('anker-disconnect').onclick = () => run(() => window.halyard.ankerDisconnect(), 'Disconnected. Queued calls remain bound to their original account. Revoke this device in Anker to invalidate its key.');
  $('anker-refresh').onclick = () => run(() => window.halyard.ankerStatus());
  $('anker-preview').onclick = () => run(async () => { const result = await window.halyard.ankerPreview(); $('anker-transcript').textContent = result.transcript || 'No transcript yet.'; if (result.overflow) throw new Error('Capture exceeded the upload limit; partial sync is blocked.'); }, 'Review the transcript before queueing.');
  $('anker-queue').onclick = () => run(async () => { const state = await window.halyard.ankerQueue({ title: $('anker-title').value.trim(), consent: $('anker-consent').checked }); $('anker-consent').checked = false; return state; }, 'Capture saved to the encrypted queue. Choose Upload queued calls when ready.');
  $('anker-upload').onclick = () => run(() => window.halyard.ankerUpload(), 'Upload pass finished. Pending retries remain in the queue. Open Anker to review saved calls.');
  document.querySelector('[data-tab="anker"]').addEventListener('click', () => run(() => window.halyard.ankerStatus()));

  // ── live sync ────────────────────────────────────────────────────────────
  const LIVE_TEXT = { off: '', idle: 'Live sync is on. It starts with the first words of the next call.', live: 'Live: the call is going to your workspace.', retrying: 'Reconnecting. Nothing is lost; the words are held here.', stopped: 'Live sync has stopped.' };
  function renderLive(live) {
    const el = $('anker-live-status'); if (!el || !live) return;
    el.textContent = `${LIVE_TEXT[live.status] || ''}${live.error ? ` ${live.error}` : ''}${live.pending ? ` ${live.pending} not sent yet.` : ''}`.trim();
  }
  window.halyard.onAnkerLiveState?.(renderLive);
  $('anker-live-sync').onchange = event => run(async () => { const state = await window.halyard.ankerLiveSync(event.target.checked); renderLive(state.live); return state; },
    event.target.checked ? 'Live sync on. The next call is sent to your workspace as it is said.' : 'Live sync off. Nothing is sent during calls.');

  // ── live assist ───────────────────────────────────────────────────────────
  $('anker-live-assist').onchange = event => run(
    () => window.halyard.ankerLiveAssist(event.target.checked),
    event.target.checked
      ? 'Live assist on. Asking sends a window of the running transcript to your workspace.'
      : 'Live assist off. Nothing is sent during calls.',
  );

  // Answers land in the same message list as the local assistant, so the user
  // reads them where they are already looking. The source is labelled: an
  // answer from the workspace is a different kind of claim from one the local
  // model made up, and the two must not be mistaken for each other.
  let asking = false;
  const askButton = $('anker-ask-btn');
  async function ask() {
    if (asking) return;
    const messages = document.getElementById('messages');
    const input = document.getElementById('input');
    const question = (input?.value || '').trim();
    asking = true;
    askButton.disabled = true;
    const label = askButton.querySelector('span:nth-child(2)');
    const original = label ? label.textContent : '';
    if (label) label.textContent = 'Asking Anker…';
    if (question) {
      const bubble = document.createElement('div');
      bubble.className = 'user-bubble';
      bubble.textContent = question;
      messages.appendChild(bubble);
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const answer = document.createElement('div');
    answer.className = 'ai-text';
    messages.appendChild(answer);
    messages.scrollTop = messages.scrollHeight;
    try {
      const result = await window.halyard.ankerAsk(question);
      answer.textContent = result.answer || 'Anker had nothing to add.';
      const source = document.createElement('div');
      source.className = 'ai-text small';
      source.textContent = result.tools?.length
        ? `From your Anker workspace · ${result.tools.join(', ')}`
        : 'From your Anker workspace';
      messages.appendChild(source);
    } catch (error) {
      // Anker being unreachable must not read like the call broke.
      answer.textContent = clean(error) || 'Anker could not answer. Your call and local assistant are unaffected.';
    } finally {
      asking = false;
      askButton.disabled = false;
      if (label) label.textContent = original;
      messages.scrollTop = messages.scrollHeight;
    }
  }
  askButton.addEventListener('click', ask);

  // Reflect the stored state at startup, so the button is correct before the
  // settings pane has ever been opened. Failure here is silent on purpose:
  // the overlay must not open with an error over a locked credential store.
  window.halyard.ankerStatus().then(render).catch(() => {});
})();
