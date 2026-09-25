// Key figures for a note, found in code rather than by the model.
//
// Numbers are the most-checked part of call notes and the part a model is most
// likely to round, merge or drop (docs/skills-playbooks-and-notes-2026-09-25.md).
// Each figure keeps the sentence it was said in and who said it, so it can be
// checked against the call without scrolling the transcript.

const { FIGURE_PATTERNS } = require('./rolling-summary');

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const NOTE_PATTERNS = [
  ...FIGURE_PATTERNS,
  /\b\d[\d,.]*\s?(?:k|m|mm|bn)\b/gi,                                   // 40k, 2.5m, 1bn
  /\b\d+(?:\.\d+)?\s?x\b/gi,                                           // 3x, 1.5 x
  /\bQ[1-4](?:\s?(?:20)?\d{2})?\b/g,                                   // Q4, Q1 2027
  new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, 'gi'), // March 15th
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})\\b`, 'gi'), // 15th of March
  /\b\d{1,3}(?:,\d{3})+\b/g,                                           // 12,000
];
const MAX_FIGURES = 100;
const MAX_CONTEXT = 220;

// "[14:05] Them: text" or "Other participant: text" → { who, text }
function splitLine(line) {
  const m = /^\s*(?:\[\d{1,2}:\d{2}(?::\d{2})?\]\s*)?(You|Them|Other participant)\s*:\s*(.*)$/i.exec(line);
  if (!m) return { who: '', text: line.trim() };
  return { who: /^you$/i.test(m[1]) ? 'You' : 'Them', text: m[2].trim() };
}

function sentencesOf(text) {
  return String(text).split(/(?<=[.!?])\s+(?=[A-Z0-9"'“])/).map((s) => s.trim()).filter(Boolean);
}

/**
 * @param {string} transcript
 * @returns {{ value: string, context: string, who: string }[]} in the order said
 */
function extractNoteFigures(transcript) {
  const out = [];
  const seen = new Set();
  for (const line of String(transcript || '').split('\n')) {
    const { who, text } = splitLine(line);
    if (!text) continue;
    for (const sentence of sentencesOf(text)) {
      const found = [];
      for (const re of NOTE_PATTERNS) {
        re.lastIndex = 0;
        for (const m of sentence.matchAll(re)) found.push({ value: m[0].trim(), at: m.index });
      }
      // In the order they appear; a figure inside a longer one ("5" in "$5m") is the same figure.
      found.sort((a, b) => a.at - b.at || b.value.length - a.value.length);
      const kept = [];
      for (const f of found) {
        if (f.value.length < 2) continue;
        if (kept.some((k) => f.at >= k.at && f.at + f.value.length <= k.at + k.value.length)) continue;
        kept.push(f);
      }
      for (const f of kept) {
        const key = (f.value + '|' + sentence).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const context = sentence.length > MAX_CONTEXT ? sentence.slice(0, MAX_CONTEXT - 1) + '…' : sentence;
        out.push({ value: f.value, context, who });
        if (out.length >= MAX_FIGURES) return out;
      }
    }
  }
  return out;
}

module.exports = { extractNoteFigures, MAX_FIGURES };
