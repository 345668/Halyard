// Skill files: skills/<name>/SKILL.md, loaded at runtime.
//
// The format follows Anthropic's Agent Skills (SKILL.md with `name` and
// `description` frontmatter, a Markdown body, optional sibling files), so a
// skill can be written, edited and tuned without touching code. Design and
// rationale: docs/skills-and-prompting-2026-09-23.md.
//
// Halyard reads one extra frontmatter block, `halyard:`, which the model never
// sees:
//
//   halyard:
//     base: interview | call     which built-in action set supplies the request
//                                and output rules (default: call)
//     replaces: interview        take over a built-in skill's settings slot
//     modes: [say, assist, …]    actions this skill takes over (default: all)
//     context: [resume, jobDescription, stories]   stored fields it may send
//     maxTokens: { say: 700 }    per-action caps (never above the app limit)
//     mode: "Sales call"         short label in the mode switcher (default: the # title)
//     order: 20                  position in the mode switcher (lower first)
//     answerLength: short | long spoken-answer length for call-based skills
//     notesFocus: "…"            what the notetaker should pull out of a call
//                                in this mode (one line; see src/skills.js)
//     prepHint: "…"              what to paste in the Prep tab for this mode
//
// Action sections: a body heading `## Action: say` (or `## Action: say,
// answerThis`) starts a section sent only with those actions; the rest of the
// body is shared. Design: docs/skills-playbooks-and-notes-2026-09-25.md.
//
// Next to SKILL.md, two optional files are loaded with the skill:
//   stories.md — a story bank (interview)
//   notes.md   — reference facts: company metrics, fund thesis, pricing…
//
// Two places are searched: the skills shipped in the app, then the user's own
// folder (userData/skills). A user skill with the same name wins, so a shipped
// skill can be customised by copying it.
//
// Deliberately NOT a general YAML parser: frontmatter is a handful of scalar,
// list and one-level map values, and a dependency for that would have to ship
// in the app. Anything the parser does not understand is reported, not guessed.

const fs = require('fs');
const path = require('path');

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED = /anthropic|claude/;
const KNOWN_MODES = ['assist', 'say', 'followup', 'recap', 'ask', 'answerThis'];
const KNOWN_CONTEXT = ['resume', 'jobDescription', 'stories'];
// Actions a body section can target: the overlay's actions, plus the Prep
// brief and the notetaker's two drafts.
const SECTION_ACTIONS = [...KNOWN_MODES, 'prep', 'notes', 'email'];
const ACTION_HEADING = /^##\s+Action:\s*(.+?)\s*$/;

/**
 * Split a body into the shared part and its action sections.
 * @returns {{ shared: string, sections: {actions: string[], text: string}[], errors: string[] }}
 */
function splitActionSections(body) {
  const shared = [];
  const sections = [];
  const errors = [];
  let current = null;
  for (const line of String(body || '').split('\n')) {
    const action = ACTION_HEADING.exec(line);
    if (action) {
      const actions = action[1].split(',').map((a) => a.trim()).filter(Boolean);
      for (const a of actions) if (!SECTION_ACTIONS.includes(a)) errors.push(`unknown action section "${a}"`);
      current = { actions, lines: [] };
      sections.push(current);
      continue;
    }
    // Any other level-2 heading ends an action section.
    if (current && /^##\s/.test(line)) current = null;
    (current ? current.lines : shared).push(line);
  }
  return {
    shared: shared.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    sections: sections.map((sec) => ({ actions: sec.actions, text: sec.lines.join('\n').trim() })),
    errors,
  };
}

/** The body as one action sees it: the shared part and that action's sections. */
function bodyFor(skill, action) {
  if (!skill || !skill.sections) return skill ? skill.body : '';
  const own = skill.sections.filter((sec) => sec.actions.includes(action) && sec.text).map((sec) => sec.text);
  return [skill.shared, ...own].filter(Boolean).join('\n\n');
}
const BODY_LIMIT = 20000; // characters; the guidance is "under ~500 lines"

function parseScalar(raw) {
  const v = raw.trim();
  if (v === '') return '';
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map((x) => parseScalar(x)).filter((x) => x !== '');
  if (/^\{.*\}$/.test(v)) {
    const out = {};
    for (const pair of v.slice(1, -1).split(',')) {
      const i = pair.indexOf(':');
      if (i > 0) out[pair.slice(0, i).trim()] = parseScalar(pair.slice(i + 1));
    }
    return out;
  }
  if (/^(['"]).*\1$/.test(v)) return v.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === 'true' || v === 'false') return v === 'true';
  return v;
}

/** Split `---` frontmatter from the body and parse it. */
function parseSkillMarkdown(text) {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(src);
  if (!m) return { meta: null, body: src.trim(), errors: ['missing --- frontmatter'] };
  const meta = {};
  const errors = [];
  let parent = null;
  for (const line of m[1].split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const nested = /^\s{2,}([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (top) {
      if (top[2].trim() === '') { meta[top[1]] = {}; parent = top[1]; }
      else { meta[top[1]] = parseScalar(top[2]); parent = null; }
    } else if (nested && parent) {
      meta[parent][nested[1]] = parseScalar(nested[2]);
    } else {
      errors.push(`unreadable frontmatter line: ${line.trim()}`);
    }
  }
  return { meta, body: m[2].trim(), errors };
}

/** The same rules Anthropic's skills use, plus Halyard's own fields. */
function validateSkill(meta, body) {
  const errors = [];
  if (!meta) return ['missing frontmatter'];
  const name = meta.name;
  if (typeof name !== 'string' || !name) errors.push('name is required');
  else {
    if (name.length > 64) errors.push('name is longer than 64 characters');
    if (!NAME_RE.test(name)) errors.push('name must be lowercase letters, numbers and hyphens');
    if (RESERVED.test(name)) errors.push('name must not contain "anthropic" or "claude"');
  }
  const d = meta.description;
  if (typeof d !== 'string' || !d.trim()) errors.push('description is required');
  else if (d.length > 1024) errors.push('description is longer than 1024 characters');
  if (/<[a-z/][^>]*>/i.test(`${name || ''} ${d || ''}`)) errors.push('name and description must not contain XML tags');
  if (!body) errors.push('the body is empty');
  if (body && body.length > BODY_LIMIT) errors.push(`the body is longer than ${BODY_LIMIT} characters`);

  const h = meta.halyard || {};
  if (h.base && !['interview', 'call'].includes(h.base)) errors.push('halyard.base must be "interview" or "call"');
  if (h.answerLength && !['short', 'long'].includes(h.answerLength)) errors.push('halyard.answerLength must be "short" or "long"');
  if (h.notesFocus !== undefined && (typeof h.notesFocus !== 'string' || h.notesFocus.length > 600)) errors.push('halyard.notesFocus must be text of at most 600 characters');
  if (h.prepHint !== undefined && (typeof h.prepHint !== 'string' || h.prepHint.length > 400)) errors.push('halyard.prepHint must be text of at most 400 characters');
  errors.push(...splitActionSections(body).errors);
  if (h.order !== undefined && !Number.isFinite(h.order)) errors.push('halyard.order must be a number');
  for (const mode of [].concat(h.modes || [])) if (!KNOWN_MODES.includes(mode)) errors.push(`halyard.modes: unknown action "${mode}"`);
  for (const field of [].concat(h.context || [])) if (!KNOWN_CONTEXT.includes(field)) errors.push(`halyard.context: unknown field "${field}"`);
  return errors;
}

function readIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** One skill directory → a skill record, or { error }. */
function loadSkillDir(dir, source) {
  const text = readIfExists(path.join(dir, 'SKILL.md'));
  if (text === null) return null;
  const { meta, body, errors: parseErrors } = parseSkillMarkdown(text);
  const errors = parseErrors.concat(validateSkill(meta, body));
  const where = path.join(dir, 'SKILL.md');
  if (errors.length) return { error: `${where}: ${errors.join('; ')}` };
  const h = meta.halyard || {};
  // The optional story bank travels with the skill and is loaded with it.
  const stories = readIfExists(path.join(dir, 'stories.md'));
  const notes = readIfExists(path.join(dir, 'notes.md'));
  const title = (/^#\s+(.+)$/m.exec(body) || [])[1];
  const split = splitActionSections(body);
  return {
    id: h.replaces || meta.name,
    name: meta.name,
    title: title ? title.trim() : meta.name,
    description: meta.description.trim(),
    body,
    shared: split.shared,
    sections: split.sections,
    stories: stories && stories.trim() ? stories.trim() : null,
    notes: notes && notes.trim() ? notes.trim() : null,
    mode: typeof h.mode === 'string' && h.mode.trim() ? h.mode.trim() : null,
    order: Number.isFinite(h.order) ? h.order : 100,
    answerLength: h.answerLength || null,
    prepHint: typeof h.prepHint === 'string' && h.prepHint.trim() ? h.prepHint.trim() : null,
    notesFocus: typeof h.notesFocus === 'string' && h.notesFocus.trim() ? h.notesFocus.trim() : null,
    base: h.base || 'call',
    modes: h.modes ? [].concat(h.modes) : KNOWN_MODES.slice(),
    context: [].concat(h.context || []),
    maxTokens: h.maxTokens && typeof h.maxTokens === 'object' ? h.maxTokens : {},
    source,
    path: where,
  };
}

/**
 * All skills in the given roots, later roots overriding earlier ones by id.
 * @param {{dir: string, source: string}[]} roots
 * @returns {{ skills: object[], errors: string[] }}
 */
function loadSkillFiles(roots) {
  const byId = new Map();
  const errors = [];
  for (const { dir, source } of roots) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skill = loadSkillDir(path.join(dir, entry.name), source);
      if (!skill) continue;
      if (skill.error) { errors.push(skill.error); continue; }
      byId.set(skill.id, skill);
    }
  }
  return { skills: [...byId.values()], errors };
}

module.exports = { parseSkillMarkdown, validateSkill, loadSkillDir, loadSkillFiles, splitActionSections, bodyFor, KNOWN_MODES, KNOWN_CONTEXT, SECTION_ACTIONS };
