import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { search, terms } from '../mcp-servers/course-search.mjs';

const cards = JSON.parse(fs.readFileSync(new URL('../../samples/sanitized-source-cards.json', import.meta.url), 'utf8'));
const seeds = JSON.parse(fs.readFileSync(new URL('../../samples/benchmark.draft.json', import.meta.url), 'utf8'))
  .filter(r => r.origin === 'seed' && r.route === 'ai_tutor');

test('filler words never match a card on their own', () => {
  assert.deepEqual([...terms('What is the way how does it work?')], []);
  assert.deepEqual(search(cards, 'how does the and what why'), []);
});

test('plurals match their singular', () => {
  assert.ok(terms('vectors embeddings queries').has('vector'));
  assert.ok(terms('queries').has('query'));
});

test('a topic question returns its card first and no more than k cards', () => {
  const hits = search(cards, 'What is retrieval augmented generation (RAG)?', 3);
  assert.equal(hits[0].id, 'S01');
  assert.ok(hits.length <= 3);
});

// Context relevance on the first real deployment was 38% (gate 50%) because almost every question got three
// passages. Precision against the draft source labels is a free proxy for that judge metric; the labels are
// assistant drafts, so this guards against regressions rather than proving relevance.
test('retrieval precision on the seed questions stays well above the old 36%', () => {
  let returned = 0, relevant = 0, missed = 0;
  for (const r of seeds) {
    const want = new Set(String(r.source_ids).split(/[;,| ]+/).filter(Boolean));
    const got = search(cards, r.query, 3).map(c => c.id);
    returned += got.length; relevant += got.filter(id => want.has(id)).length;
    if (![...want].some(id => got.includes(id))) missed++;
  }
  assert.ok(relevant / returned >= 0.6, `precision ${(relevant / returned).toFixed(2)}`);
  assert.ok(missed <= 2, `${missed} seed questions found none of their sources`);
});
