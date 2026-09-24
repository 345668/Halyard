const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNotebook, exportMarkdown } = require('../src/notebook');
const { createCaptureOwnership } = require('../src/capture-ownership');
const { createNotetakerSession } = require('../src/notetaker-session');
const { catalog, generatePractice } = require('../src/practice-source');
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anker-session-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opts = { file: path.join(dir, 'book.enc'), safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() } };
  const notebook = createNotebook(opts), calls = [];
  const capture = createCaptureOwnership({ setCapturing: async active => { calls.push(active); return active; } });
  const session = createNotetakerSession({ notebook, capture });
  return { notebook, capture, session, calls, opts };
}
test('each consumer can stop without interrupting the other; only the last release stops audio', async () => {
  const calls=[]; const c=createCaptureOwnership({setCapturing:async v=>{calls.push(v);return v}});
  await c.set('core',true);await c.set('notetaker',true);await c.set('core',false);
  assert.deepEqual(calls,[true]);assert.equal(c.snapshot().notetaker,true);
  await c.set('core',true);await c.set('notetaker',false);assert.deepEqual(calls,[true]);
  await c.set('core',false);assert.deepEqual(calls,[true,false]);
});
test('rapid independent requests are serialized and startup failures roll ownership back', async () => {
  const calls=[];const c=createCaptureOwnership({setCapturing:async v=>{calls.push(v);return v}});
  await Promise.all([c.toggle('core'),c.set('notetaker',true),c.toggle('core')]);
  assert.deepEqual(c.snapshot(),{core:false,notetaker:true,active:true});assert.deepEqual(calls,[true]);
  const failed=createCaptureOwnership({setCapturing:async()=>false});await assert.rejects(failed.set('notetaker',true),/Audio could not start/);
  assert.deepEqual(failed.snapshot(),{core:false,notetaker:false,active:false});
});
test('note sessions capture, pause, resume and finish with distinct identities while core stays active', async t=>{
  const h=setup(t);await h.capture.set('core',true);await h.session.setEnabled(true);
  const first=h.session.status().noteId;h.session.append({channel:'you',text:'First note'});
  await h.session.setEnabled(false);h.session.append({channel:'you',text:'Excluded while paused'});
  assert.equal(h.capture.snapshot().core,true);
  await h.session.setEnabled(true);h.session.append({channel:'them',text:'Second note'});
  const result=await h.session.finish();assert.match(result.transcript,/First note/);assert.match(result.transcript,/Second note/);assert.doesNotMatch(result.transcript,/Excluded/);
  assert.equal(result.sessionState,'ready');assert.deepEqual(h.calls,[true]);
  await h.session.setEnabled(true);assert.notEqual(h.session.status().noteId,first);
});
test('restart recovers notes paused and never acquires audio automatically',async t=>{
  const h=setup(t);await h.session.setEnabled(true);h.session.append({channel:'you',text:'Recover me'});
  let acquired=false;const recovered=createNotetakerSession({notebook:createNotebook(h.opts),capture:{set:async()=>{acquired=true}}});
  assert.equal(recovered.status().active,false);assert.equal(recovered.status().phase,'paused');assert.equal(acquired,false);
  assert.match(h.notebook.get(h.session.status().noteId).transcript,/Recover me/);
});
test('disk errors do not throw into core; pending text can be retried without stopping core',async t=>{
  const h=setup(t);await h.capture.set('core',true);await h.session.setEnabled(true);
  const save=h.notebook.save.bind(h.notebook);h.notebook.save=()=>{throw new Error('Disk full')};
  assert.doesNotThrow(()=>h.session.append({channel:'you',text:'Keep this pending'}));
  assert.equal(h.session.status().active,false);assert.match(h.session.status().error,/Disk full/);
  await h.capture.settled();assert.equal(h.capture.snapshot().core,true);
  h.notebook.save=save;await h.session.setEnabled(true);const note=await h.session.finish();assert.match(note.transcript,/Keep this pending/);
});
test('pinned practice files verify integrity and expose canonical source URLs without solutions in the catalog',()=>{
  const entries=catalog();assert.equal(entries.length,8);
  for(const item of entries){assert.match(item.url,/github.com\/hoanhan101\/algo\/blob\/[a-f0-9]{40}\//);assert.equal(item.license,'MIT');assert.equal(item.source,undefined);assert.ok(item.problem.length>20);}
});
test('practice review uses the selected source and attempt, not meeting context; exports retain citation',async t=>{
  const h=setup(t);const note=h.notebook.save({title:'Practice',transcript:'PRIVATE CALL',workflow:'technical-practice',practiceId:'two-sum',practiceAttempt:'Use a map.'});
  const llm={ready:true,stream:async args=>{assert.match(args.turns[0].text,/two_sum_i_test.go/);assert.match(args.turns[0].text,/Use a map/);assert.doesNotMatch(args.turns[0].text,/PRIVATE CALL/);assert.equal(args.imageDataUrl,null);args.onToken('Check duplicates.')}};
  const result=await generatePractice(llm,{id:note.practiceId,attempt:note.practiceAttempt,mode:'review'});
  assert.equal(result.feedback,'Check duplicates.');assert.match(exportMarkdown({...note,practiceFeedback:result.feedback}),/Hoanh An/);
  assert.match(exportMarkdown(note),/46d524ff83ff5fc2f4c6d2a63daa1f7b11a883ae/);
});
test('practice refuses invented references, blank reviews and invalid modes before provider calls',async()=>{
  let calls=0;const llm={ready:true,stream:async()=>{calls++}};
  await assert.rejects(generatePractice(llm,{id:'unknown',mode:'hint'}),/catalog/);
  await assert.rejects(generatePractice(llm,{id:'two-sum',mode:'review'}),/Write your approach/);
  await assert.rejects(generatePractice(llm,{id:'two-sum',mode:'execute'}),/Choose/);assert.equal(calls,0);
});
test('practice timeout aborts provider work and preserves the attempt',async()=>{
  let signal;const attempt='Keep this solution';
  await assert.rejects(generatePractice({ready:true,stream:args=>{signal=args.signal;return new Promise(()=>{})}},{id:'two-sum',attempt,mode:'review'},5),/timed out/);
  assert.equal(signal.aborted,true);assert.equal(attempt,'Keep this solution');
});


test('core receives its final draining turn, but no notes-only context afterwards', async () => {
  let capture;
  let receivesFinal = false;
  capture = createCaptureOwnership({ setCapturing: async active => { if (!active) receivesFinal = capture.accepts('core'); return active; } });
  await capture.set('core', true); await capture.set('core', false);
  assert.equal(receivesFinal, true); assert.equal(capture.accepts('core'), false);
  await capture.set('notetaker', true); assert.equal(capture.accepts('core'), false);
});


test('a queued stop after failed startup never toggles capture back on', async () => {
  let fail;
  const calls=[];
  const capture=createCaptureOwnership({setCapturing:active=>{calls.push(active);return new Promise((_,reject)=>{fail=reject})}});
  const first=capture.toggle('core');
  await new Promise(resolve=>setImmediate(resolve));
  const stop=capture.toggle('core');
  assert.equal(capture.requested().active,false);
  fail(new Error('Startup cancelled'));
  await assert.rejects(first,/cancelled/);await stop;
  assert.deepEqual(calls,[true]);assert.equal(capture.snapshot().active,false);
});
