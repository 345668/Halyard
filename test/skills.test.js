const test = require('node:test');
const assert = require('node:assert/strict');
const { CALL_MODES, INTERVIEW_MODES, MODES } = require('../src/prompts');
const { resolveAction, activeSkill } = require('../src/skills');

const RESUME = 'ZZ_RESUME_SENTINEL Senior engineer at Acme, 2019–2024. Led the payments platform.';
const settings = (skills) => ({ resumeText: RESUME, jobDescription: 'ZZ_JD_SENTINEL', starStories: 'ZZ_STORY_SENTINEL', skills });
const transcript = [{ channel: 'them', text: 'Tell me about a time you led a project.' }];

test('call intelligence is the default mode set', () => {
  assert.equal(MODES, CALL_MODES);
});

test('no skill: call prompts, and no résumé, JD or stories reach the model', () => {
  for (const mode of ['assist', 'say', 'followup', 'recap', 'ask', 'answerThis']) {
    const a = resolveAction(settings(undefined), mode, transcript);
    assert.equal(a.skill, null);
    assert.equal(a.def, CALL_MODES[mode], mode);
    assert.equal(a.context, null, mode);
    assert.equal(a.category, null, mode);
    const system = a.def.buildSystem(a.context, '');
    for (const sentinel of ['ZZ_RESUME_SENTINEL', 'ZZ_JD_SENTINEL', 'ZZ_STORY_SENTINEL']) {
      assert.ok(!system.includes(sentinel), `${mode} leaked ${sentinel}`);
    }
  }
});

test('call prompts do not frame the call as a job interview', () => {
  for (const [mode, def] of Object.entries(CALL_MODES)) {
    if (mode === 'leetcode') continue;
    const text = def.buildSystem(null, '') + '\n' + def.build({ transcript, userText: 'q' });
    assert.doesNotMatch(text, /\b(candidate|interviewer|résumé|resume)\b/i, mode);
    assert.doesNotMatch(text, /\bSTAR\b/, mode);
    assert.match(text, /You are Halyard/, mode);
    assert.match(text, /not a chat assistant/, mode);
  }
});

test('interview skill: the original prompts plus its own context', () => {
  const s = settings({ interview: true });
  assert.equal(activeSkill(s).id, 'interview');
  const a = resolveAction(s, 'say', transcript);
  assert.equal(a.def, INTERVIEW_MODES.say);
  assert.match(a.context, /ZZ_RESUME_SENTINEL/);
  assert.equal(a.category, 'behavioral');
  assert.match(a.def.buildSystem(a.context, ''), /candidate/);
});

test('leetcode is the same strict solver with or without the skill', () => {
  assert.equal(resolveAction(settings(undefined), 'leetcode', []).def.build(), INTERVIEW_MODES.leetcode.build());
  assert.equal(resolveAction(settings({ interview: true }), 'leetcode', []).context, null);
});

test('an unknown action resolves to nothing', () => {
  assert.equal(resolveAction(settings(undefined), 'nope', []).def, null);
});

// ── Skill files ─────────────────────────────────────────────────────────────
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configureSkillRoots, listSkills } = require('../src/skills');

test('the shipped interview skill file takes over the interview slot, keeps the output rules', () => {
  configureSkillRoots([{ dir: path.join(__dirname, '..', 'skills'), source: 'app' }]);
  try {
    const listed = listSkills().filter((s) => s.id === 'interview');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].source, 'app');
    const a = resolveAction(settings({ interview: true }), 'say', transcript);
    assert.notEqual(a.def, INTERVIEW_MODES.say, 'the file version is used');
    const system = a.def.buildSystem(a.context, '');
    assert.match(system, /Answer shape by question/, 'skill body is the instructions');
    assert.match(system, /ZZ_RESUME_SENTINEL/, 'declared context is sent');
    assert.match(system, /Never mention being an AI/, 'guard is always present');
    const turn = a.def.build({ transcript, previous: [] });
    assert.match(turn, /Reply with ONLY the exact words/, 'output contract inherited from the base action');
    assert.equal(a.def.maxTokens, 700);
    assert.equal(a.category, 'behavioral');
    // The coding solver is never a skill's to change.
    assert.equal(resolveAction(settings({ interview: true }), 'leetcode', []).def.build(), INTERVIEW_MODES.leetcode.build());
  } finally {
    configureSkillRoots([]);
  }
});

test('a call-based skill file sends no personal documents unless it declares them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-skills-'));
  fs.mkdirSync(path.join(root, 'pitch'));
  fs.writeFileSync(path.join(root, 'pitch', 'SKILL.md'),
    '---\nname: pitch-practice\ndescription: Founder pitch. Use in fundraising calls.\nhalyard:\n  modes: [say]\n---\n\n# Pitch\n\nSpeak as the founder.');
  configureSkillRoots([{ dir: root, source: 'user' }]);
  try {
    const s = settings({ 'pitch-practice': true });
    const say = resolveAction(s, 'say', transcript);
    assert.equal(say.context, null);
    assert.match(say.def.buildSystem(say.context, ''), /Speak as the founder/);
    assert.equal(resolveAction(s, 'recap', transcript).def, CALL_MODES.recap, 'actions it does not list use the base');
  } finally {
    configureSkillRoots([]);
  }
});

test('with no skill files, the built-in interview skill is still there', () => {
  configureSkillRoots([{ dir: '/nonexistent', source: 'app' }]);
  assert.equal(resolveAction(settings({ interview: true }), 'say', transcript).def, INTERVIEW_MODES.say);
  configureSkillRoots([]);
});

// ── Call modes (2026-09-24) ────────────────────────────────────────────────
test('the four shipped modes load, in switcher order, with their labels', () => {
  configureSkillRoots([{ dir: path.join(__dirname, '..', 'skills'), source: 'app' }]);
  try {
    const modes = listSkills().map((s) => [s.id, s.mode]);
    assert.deepEqual(modes, [
      ['interview', 'Job interview'],
      ['sales-call', 'Sales call'],
      ['founder-investor-call', 'Investor call · Founder'],
      ['vc-investor-call', 'Investor call · VC'],
    ]);
  } finally { configureSkillRoots([]); }
});

test('each call mode frames the roles correctly and sends no personal documents', () => {
  configureSkillRoots([{ dir: path.join(__dirname, '..', 'skills'), source: 'app' }]);
  try {
    const expect = {
      'sales-call': /"You" is the seller; "Them" is the buyer/,
      'founder-investor-call': /"You" is the founder; "Them" is the investor/,
      'vc-investor-call': /"You" is the investor; "Them" is the founder/,
    };
    for (const [id, role] of Object.entries(expect)) {
      const a = resolveAction(settings({ [id]: true }), 'say', transcript);
      assert.equal(a.skill.id, id);
      assert.equal(a.context, null, id + ' sends no résumé or JD');
      const system = a.def.buildSystem(a.context, '');
      assert.match(system, role, id);
      assert.doesNotMatch(system, /ZZ_RESUME_SENTINEL|ZZ_JD_SENTINEL/);
      assert.match(a.def.build({ transcript, previous: [] }), /Reply with ONLY the exact words/, id + ' keeps the spoken-only contract');
    }
  } finally { configureSkillRoots([]); }
});

test('founder answers may run long; seller and investor answers stay short', () => {
  configureSkillRoots([{ dir: path.join(__dirname, '..', 'skills'), source: 'app' }]);
  try {
    const turn = (id) => resolveAction(settings({ [id]: true }), 'say', transcript).def.build({ transcript, previous: [] });
    assert.match(turn('founder-investor-call'), /45–90 seconds spoken/);
    assert.match(turn('sales-call'), /1–4 sentences/);
    assert.match(turn('vc-investor-call'), /1–4 sentences/);
    assert.equal(resolveAction(settings({ 'founder-investor-call': true }), 'say', transcript).def.maxTokens, 520);
  } finally { configureSkillRoots([]); }
});

test('notes.md next to a skill reaches the prompt as the user\'s own facts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'halyard-skills-'));
  fs.cpSync(path.join(__dirname, '..', 'skills', 'founder-investor-call'), path.join(root, 'founder-investor-call'), { recursive: true });
  fs.writeFileSync(path.join(root, 'founder-investor-call', 'notes.md'), '## Metrics\nMRR ZZ_MRR_SENTINEL, growing 18% MoM.');
  configureSkillRoots([{ dir: root, source: 'user' }]);
  try {
    const a = resolveAction(settings({ 'founder-investor-call': true }), 'say', transcript);
    assert.match(a.def.buildSystem(null, ''), /Reference notes[\s\S]*ZZ_MRR_SENTINEL/);
  } finally { configureSkillRoots([]); }
});

test('switching mode takes effect on the next action', () => {
  configureSkillRoots([{ dir: path.join(__dirname, '..', 'skills'), source: 'app' }]);
  try {
    const s = settings({ 'sales-call': true });
    assert.match(resolveAction(s, 'recap', transcript).def.buildSystem(null, ''), /Sales call/);
    s.skills = { 'sales-call': false, 'vc-investor-call': true };
    assert.match(resolveAction(s, 'recap', transcript).def.buildSystem(null, ''), /investment memo/);
    s.skills = { 'vc-investor-call': false };
    assert.equal(resolveAction(s, 'recap', transcript).def, CALL_MODES.recap, 'General');
  } finally { configureSkillRoots([]); }
});
