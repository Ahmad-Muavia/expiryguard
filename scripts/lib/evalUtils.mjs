// Shared helpers for the evaluation scripts (Node only).
import fs from 'node:fs';
import { parseOcrLines } from '../../src/services/dateParser.js';

export function readPgm(file) {
  const buf = fs.readFileSync(file);
  let pos = 0;
  const tk = [];
  while (tk.length < 4) {
    while (/\s/.test(String.fromCharCode(buf[pos]))) pos++;
    let t = '';
    while (!/\s/.test(String.fromCharCode(buf[pos]))) t += String.fromCharCode(buf[pos++]);
    tk.push(t);
  }
  pos++;
  const [, w, h] = tk.map(Number);
  return { gray: new Float32Array(buf.subarray(pos, pos + w * h)), w, h };
}

export function tessLines(data) {
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    lines.push({ text: (l.text || '').trim(), confidence: l.confidence, bbox: l.bbox, words: (l.words || []).map((w) => ({ text: w.text, confidence: w.confidence, bbox: w.bbox })) });
  }
  return lines;
}

/** Per ground-truth date: correct | user-choice | wrong | missed. */
export function judgeParsed(parsed, truth) {
  return truth.map((f) => {
    const c = parsed.fields[f.kind] && parsed.candidates.find((x) => x.id === parsed.fields[f.kind]);
    if (!c) return 'missed';
    if (c.selected !== null) return c.interpretations[c.selected].value === f.value ? 'correct' : 'wrong';
    return c.interpretations.some((i) => i.value === f.value) ? 'user-choice' : 'wrong';
  });
}

export function judge(result, truth) {
  return judgeParsed(parseOcrLines(result.lines, { overallConfidence: result.confidence }), truth);
}

const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function similarity(a, b) {
  a = norm(a);
  b = norm(b);
  if (!a.length && !b.length) return 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return 1 - d[a.length][b.length] / Math.max(a.length, b.length);
}

/** 'full' if the guess is the whole product name, 'partial' if it is the brand or product line. */
export function judgeName(guess, gt) {
  if (similarity(guess, gt.name) >= 0.85) return 'full';
  if (similarity(guess, gt.brand) >= 0.85 || similarity(guess, gt.product) >= 0.85) return 'partial';
  return 'none';
}
