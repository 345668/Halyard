const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createAnkerSync } = require('../src/anker-sync');
const token = `anker_call_${'a'.repeat(43)}`;
// Test cipher only: production uses Electron safeStorage and rejects basic_text.
const key = crypto.randomBytes(32);
const safeStorage = { isEncryptionAvailable: () => true,
  encryptString: s => { const iv=crypto.randomBytes(16); const c=crypto.createCipheriv('aes-256-cbc',key,iv); return Buffer.concat([iv,c.update(s),c.final()]); },
  decryptString: b => { const c=crypto.createDecipheriv('aes-256-cbc',key,b.subarray(0,16)); return Buffer.concat([c.update(b.subarray(16)),c.final()]).toString(); } };
function setup(t, handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anker-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 100000;
  const options = { file: path.join(dir,'sync.enc'), safeStorage, now: () => clock, fetchImpl: handler };
  return { options, client: createAnkerSync(options), advance: () => { clock += 600000; } };
}
const identity = (userId='u',orgId='a') => ({ ok: true, json: async () => ({ scope:{userId,orgId,persona:'founder',workspace:'Company'},permissions:['calls:upload'] }) });
const capture = () => ({ title:'Call', transcript:'You: Please send the model. Other: Tomorrow.', consent:true, externalId:crypto.randomUUID() });
test('encrypted queue survives restart and lost responses retry with the same ID', async t => {
  const uploaded=[]; let fail=true;
  const {client,options,advance} = setup(t, async (url, req) => {
    assert.equal(url,'https://www.an-ker.de/api/calls/sync'); assert.equal(req.redirect,'error');
    if(req.method==='GET') return identity();
    uploaded.push(JSON.parse(req.body));
    if(fail) { fail=false; throw new Error('Lost response'); }
    return {ok:true,json:async()=>({call:{id:'server-call'},duplicate:true})};
  });
  await client.connect(token); client.enqueue(capture());
  const raw=fs.readFileSync(options.file).toString(); assert.ok(!raw.includes(token)); assert.ok(!raw.includes('Please send'));
  assert.ok(!JSON.stringify(client.status()).includes(token));
  await assert.rejects(client.upload(), /retained/); advance();
  const reopened=createAnkerSync(options); assert.equal(reopened.status().queue.length,1);
  await reopened.upload(); assert.equal(reopened.status().queue.length,0); assert.equal(uploaded[0].externalId,uploaded[1].externalId);
});
test('account changes, missing consent and insecure storage fail closed', async t => {
  let account='u'; const {client,options}=setup(t,async()=>identity(account));
  await client.connect(token);
  assert.throws(()=>client.enqueue({...capture(),consent:false}),/permission/);
  client.enqueue(capture()); account='someone-else';
  await assert.rejects(client.connect(token),/different account/);
  client.disconnect(); assert.equal(client.status().queue.length,1);
  await assert.rejects(client.upload(),/Connect Anker/);
  const insecure=createAnkerSync({...options,safeStorage:{...safeStorage,getSelectedStorageBackend:()=> 'basic_text'}});
  assert.throws(()=>insecure.status(),/Insecure/);
});
test('revocation retains pending transcripts; conflicts are blocked, never overwritten', async t => {
  let code=401;
  const {client,advance}=setup(t,async(_url,req)=>req.method==='GET'?identity():({ok:false,status:code,json:async()=>({})}));
  await client.connect(token); const value=capture(); client.enqueue(value);
  assert.throws(()=>client.enqueue(value),/already/);
  await assert.rejects(client.upload(),/Reconnect/); assert.equal(client.status().queue.length,1);
  code=409; advance(); await assert.rejects(client.upload(),/conflict/);
  assert.equal(client.status().queue[0].status,'blocked');
});
test('parallel operations are serialized and failed local persistence is never reported as saved', async t => {
  let release; const {client,options}=setup(t,()=>new Promise(resolve=>{release=resolve}));
  const connect=client.connect(token);
  await assert.rejects(client.connect(token),/running/); release(identity()); await connect;
  fs.mkdirSync(`${options.file}.tmp`);
  assert.throws(()=>client.enqueue(capture())); assert.equal(client.status().queue.length,0);
});

// ---- live assist -----------------------------------------------------------
// Sending a window of the running transcript is a different promise from
// queuing one the user picked, so it is off until they turn it on.

test('live assist refuses until it is explicitly turned on', async t => {
  let called = 0;
  const { client } = setup(t, async (url) => {
    if (url.endsWith('/api/calls/sync')) return identity();
    called += 1;
    return { ok: true, json: async () => ({ answer: 'a' }) };
  });
  await client.connect(token);
  await assert.rejects(client.ask({ question: 'who is this' }), /Turn on live assist/);
  assert.equal(called, 0, 'nothing may be sent before consent');

  client.setLiveAssist(true);
  const result = await client.ask({ question: 'who is this' });
  assert.equal(called, 1);
  assert.equal(result.answer, 'a');
});

test('live assist requires a connected workspace and rejects an oversized window locally', async t => {
  let called = 0;
  const { client } = setup(t, async (url) => {
    if (url.endsWith('/api/calls/sync')) return identity();
    called += 1;
    return { ok: true, json: async () => ({ answer: 'a' }) };
  });
  await assert.rejects(client.ask({ question: 'x' }), /Connect an Anker workspace/);
  await client.connect(token);
  client.setLiveAssist(true);
  await assert.rejects(client.ask({ window: 'x'.repeat(6001) }), /too long/);
  await assert.rejects(client.ask({}), /Ask a question/);
  assert.equal(called, 0, 'no round trip for input the client can reject itself');
});

test('live assist sends the connection key as a bearer and surfaces the server message', async t => {
  let seen = null;
  const { client } = setup(t, async (url, req) => {
    if (url.endsWith('/api/calls/sync')) return identity();
    seen = { url, req };
    return { ok: false, status: 429, json: async () => ({ error: 'Slow down — too many questions in the last minute.' }) };
  });
  await client.connect(token);
  client.setLiveAssist(true);
  await assert.rejects(client.ask({ question: 'again' }), /Slow down/);
  assert.equal(seen.url, 'https://www.an-ker.de/api/calls/agent');
  assert.equal(seen.req.headers.Authorization, `Bearer ${token}`);
  assert.equal(seen.req.redirect, 'error');
});

test('the live assist choice survives a restart and can be turned back off', async t => {
  const { client, options } = setup(t, async () => identity());
  await client.connect(token);
  client.setLiveAssist(true);
  const reopened = createAnkerSync(options);
  await assert.doesNotReject(async () => {
    // Reaching the fetch means the stored opt-in was honoured after reload.
    try { await reopened.ask({ question: 'q' }); } catch (e) {
      if (/Turn on live assist/.test(e.message)) throw e;
    }
  });
  reopened.setLiveAssist(false);
  await assert.rejects(reopened.ask({ question: 'q' }), /Turn on live assist/);
});
