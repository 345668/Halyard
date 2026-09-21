// Real renderer scripts, simulated Electron IPC. No audio or external AI calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { validateNote } = require('../src/notebook');
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
async function setup(t) {
  const errors = [], notes = [];
  let failSave = false, failSettings = false;
  const settings = { provider:'openai',theme:'light',onboarded:true,apiKeys:{},models:{openai:{fast:'model',smart:'model'}},localWhisper:{},meetingPersona:'founder' };
  const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = await JSDOM.fromFile(path.join(__dirname, '../renderer/index.html'), {
    resources: 'usable', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
      w.HTMLDialogElement.prototype.close = function() { this.open = false; };
      w.cue = {
        platform: 'linux', on() {}, log() {}, setIgnoreMouse() {},
        settingsGet: async () => structuredClone(settings),
        settingsSet: async patch => { if(failSettings) throw new Error('Settings save failed'); Object.assign(settings, patch); return structuredClone(settings); },
        platformInfo: async () => ({platform:'linux'}), captureState: async () => ({active:false}),
        whisperModels: async () => ({models:[],runtime:{available:false,message:'Test'}}),
        appLinkState: async () => ({callers:{}}), ankerStatus: async () => ({connection:null,queue:[],liveAssist:false}),
        notesList: async q => notes.filter(n => (n.title+n.summary+n.transcript).toLowerCase().includes((q||'').toLowerCase())),
        notesGet: async id => structuredClone(notes.find(n=>n.id===id)),
        notesSave: async input => {
          if(failSave) throw new Error('Test: disk full');
          const n={...validateNote(input),id:input.id||'n'+notes.length,revision:(input.revision||0)+1,updatedAt:Date.now()};
          const index=notes.findIndex(x=>x.id===n.id); if(index<0)notes.push(n);else notes[index]=n;
          return structuredClone(n);
        },
        notesCapture: async()=>({transcript:'You: Send a deck on Friday. Them: We will review next week.'}),
        notesGenerate: async()=>({summary:'Deck review planned.',keyPoints:['Review next week'],decisions:[],actionItems:['Send deck · Friday'],followUp:[]}),
        notesExport: async()=>({cancelled:true}), notesDelete: async()=>({removed:false})
      };
    }
  });
  t.after(()=>dom.window.close());
  await new Promise(resolve=>dom.window.addEventListener('load',resolve)); await tick();
  const $ = id => dom.window.document.getElementById(id);
  const click = async id=>{ $(id).click(); await tick(); };
  function input(id,value) { $(id).value=value;$(id).dispatchEvent(new dom.window.Event('input',{bubbles:true})); }
  return { dom,$,click,input,notes,settings,errors,failSave:()=>{failSave=true},failSettings:()=>{failSettings=true} };
}
test('renderer boots with all selectors valid, persists themes and saves meeting context',async t=>{
  const h=await setup(t); assert.deepEqual(h.errors,[]);
  await h.click('theme-toggle');assert.equal(h.dom.window.document.documentElement.dataset.theme,'dark');assert.equal(h.settings.theme,'dark');
  await h.click('more-btn');h.input('organization-brief','Our verified facts');h.input('meeting-agenda','Discuss next steps');await h.click('s-close');
  assert.equal(h.settings.organizationBrief,'Our verified facts');assert.equal(h.settings.meetingAgenda,'Discuss next steps');
  assert.equal(h.$('settings-scrim').classList.contains('hidden'),true);assert.equal(h.settings.theme,'dark');
});
test('notebook capture, edit, save, generate, close and reopen preserve reviewed content',async t=>{
  const h=await setup(t);await h.click('notebook-btn');assert.equal(h.$('notebook').open,true);
  await h.click('notes-capture');assert.equal(h.notes.length,1);assert.match(h.$('note-transcript').value,/Friday/);
  h.input('note-title','Investor meeting');await h.click('notes-save');assert.equal(h.notes[0].title,'Investor meeting');
  await h.click('notes-generate');assert.equal(h.$('note-summary').value,'Deck review planned.');assert.equal(h.notes[0].summary,'');
  h.input('note-summary','Reviewed: deck review planned.');await h.click('notes-close');assert.equal(h.notes[0].summary,'Reviewed: deck review planned.');
  assert.equal(h.$('notebook').open,false);assert.equal(h.dom.window.document.activeElement.id,'notebook-btn');
  await h.click('notebook-btn');assert.equal(h.$('note-title').value,'Investor meeting');assert.deepEqual(h.errors,[]);
});
test('failed saves keep notebook open and preserve unsaved editor text',async t=>{
  const h=await setup(t);await h.click('notebook-btn');h.input('note-title','Unsaved title');h.failSave();
  await h.click('notes-close');assert.equal(h.$('notebook').open,true);assert.equal(h.$('note-title').value,'Unsaved title');assert.match(h.$('notes-status').textContent,/disk full/);assert.equal(h.notes.length,0);
});
test('Escape saves and returns focus; cancelled export never reports success',async t=>{
  const h=await setup(t);await h.click('notebook-btn');h.input('note-title','Meeting');await h.click('notes-save');await h.click('notes-export');assert.match(h.$('notes-status').textContent,/cancelled/);
  h.$('notebook').dispatchEvent(new h.dom.window.Event('cancel',{cancelable:true}));await tick();assert.equal(h.$('notebook').open,false);assert.equal(h.dom.window.document.activeElement.id,'notebook-btn');
});
test('settings failures do not close the dialog',async t=>{
  const h=await setup(t);await h.click('more-btn');h.failSettings();await h.click('s-close');assert.equal(h.$('settings-scrim').classList.contains('hidden'),false);
});
