const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES } = require('../src/prompts');

test('assist mode gives a direct answer in first person', () => {
  const system = MODES.assist.buildSystem(null);
  const text = system + '\n' + MODES.assist.build({ transcript: [], userText: '' });
  // System prompt must instruct to answer in first person with no preamble
  assert.match(text, /first person/i);
  assert.match(text, /no preamble|preamble/i);
});

test('say mode produces a spoken answer not a question', () => {
  const system = MODES.say.buildSystem(null);
  const text = system + '\n' + MODES.say.build({ transcript: [], userText: '' });
  assert.match(text, /say out loud|in first person/i);
  // Must instruct to write actual spoken words (not meta-instructions)
  assert.match(text, /actual words|Write the|2.5 sentences/i);
});

test('leetcode mode ignores context block and returns coding prompt', () => {
  const system = MODES.leetcode.buildSystem('IGNORED_CONTEXT');
  assert.match(system, /competitive programmer|coding problem/i);
  assert.ok(!system.includes('IGNORED_CONTEXT'), 'leetcode should not include context block');
});

test('followup mode returns a bullet list', () => {
  const system = MODES.followup.buildSystem(null);
  assert.match(system, /bullet list|bullets/i);
});

test('all modes have a build function', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    assert.equal(typeof mode.build, 'function', `${name}.build must be a function`);
    assert.equal(typeof mode.buildSystem, 'function', `${name}.buildSystem must be a function`);
  }
});

// ── AI rules ────────────────────────────────────────────────────────────────
const RULES = 'Never use em-dashes.\nReply in 2-3 short bullet points.\nUse a casual tone.';

test('every non-leetcode mode injects AI rules into its system prompt', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    if (name === 'leetcode') continue;
    const withRules = mode.buildSystem(null, RULES);
    assert.match(withRules, /--- USER RULES ---/, `${name}.buildSystem should append USER RULES block`);
    assert.ok(withRules.includes(RULES), `${name}.buildSystem should include the user's rules verbatim`);
  }
});

test('every non-leetcode mode returns the base prompt unchanged when no rules are set', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    if (name === 'leetcode') continue;
    const without = mode.buildSystem(null, '');
    const blank = mode.buildSystem(null, null);
    assert.ok(!without.includes('USER RULES'), `${name} should not include USER RULES when aiRules is empty`);
    assert.ok(!blank.includes('USER RULES'), `${name} should not include USER RULES when aiRules is null`);
  }
});

test('leetcode mode never applies AI rules (coding answers stay strict)', () => {
  const withRules = MODES.leetcode.buildSystem(null, RULES);
  assert.ok(!withRules.includes('USER RULES'), 'leetcode must not include USER RULES');
  assert.ok(!withRules.includes(RULES), 'leetcode must not leak user rules into the prompt');
  assert.match(withRules, /competitive programmer/);
});
// ── Spoken output ───────────────────────────────────────────────────────────
// 2026-09-23: "What should I say?" came back as a plan ("I should focus on…
// I'll start by highlighting…") rather than words to say.
const { CALL_MODES, INTERVIEW_MODES, SPOKEN_ONLY, SPOKEN_MAX_TOKENS } = require('../src/prompts');

test('spoken actions end with the spoken-only contract, in both mode sets', () => {
  const ctx = { transcript: [{ channel: 'them', text: 'Tell me about yourself.' }], userText: 'Why this firm?' };
  for (const set of [CALL_MODES, INTERVIEW_MODES]) {
    for (const mode of ['say', 'answerThis']) {
      const turn = set[mode].build(ctx);
      assert.ok(turn.includes(SPOKEN_ONLY), mode + ' must carry the contract');
      assert.ok(set[mode].maxTokens >= SPOKEN_MAX_TOKENS, mode);
    }
  }
  assert.match(SPOKEN_ONLY, /ONLY the exact words/);
  assert.match(SPOKEN_ONLY, /no quotation marks/);
});

test('interview assist keeps code answers possible', () => {
  const turn = INTERVIEW_MODES.assist.build({ transcript: [] });
  assert.match(turn, /coding problem on screen, give the approach and the code/);
});

test('earlier suggestions are shown with a do-not-repeat instruction, and absent when there are none', () => {
  const ctx = { transcript: [{ channel: 'them', text: 'Tell me about yourself.' }], previous: ['ZZ_EARLIER_ANSWER'] };
  for (const set of [CALL_MODES, INTERVIEW_MODES]) {
    const turn = set.say.build(ctx);
    assert.match(turn, /ZZ_EARLIER_ANSWER/);
    assert.match(turn, /Do not repeat any of it/);
    assert.doesNotMatch(set.say.build({ transcript: ctx.transcript }), /already suggested/);
  }
});

test('interview answers are sized by question type; call answers stay short', () => {
  const { INTERVIEW_SPOKEN_MAX_TOKENS } = require('../src/prompts');
  const interview = INTERVIEW_MODES.say.build({ transcript: [] });
  assert.match(interview, /tell me about yourself[\s\S]*90–150 seconds/i);
  assert.match(interview, /tell me about a time[\s\S]*about 2 minutes/i);
  assert.equal(INTERVIEW_MODES.say.maxTokens, INTERVIEW_SPOKEN_MAX_TOKENS);
  assert.match(CALL_MODES.say.build({ transcript: [] }), /1–4 sentences/);
});

test('answer-this carries recent context, so a follow-up can be answered', () => {
  const ctx = { transcript: [{ channel: 'them', text: 'Tell me about the Northwind exit.' }, { channel: 'you', text: 'We sold in sixteen months.' }], userText: 'Why did you do it that way?' };
  for (const set of [CALL_MODES, INTERVIEW_MODES]) {
    const turn = set.answerThis.build(ctx);
    assert.match(turn, /Recent conversation, for context only:[\s\S]*Northwind[\s\S]*Why did you do it that way\?/);
  }
  assert.doesNotMatch(CALL_MODES.answerThis.build({ transcript: [], userText: 'q' }), /Recent conversation/);
});
