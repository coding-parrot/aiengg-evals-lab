// Lexical search over the checked source cards, used by the course MCP server's search_sources tool.
// Plain word overlap returned any card that shared a filler word ("the", "how", "does") with the query, so
// most questions got three passages of which one was on topic. Here a card has to share a topic word with the
// query, rare words count for more than common ones, and only cards close to the best match come back.
const STOPWORDS = new Set(`about above after again against all also and any are because been before being below between both but can
could did does doing down during each few for from further had has have having her here hers him his how into its itself just
more most not now off once only other our ours out over own same she should some such than that the their theirs them then there
these they this those through too under until very was were what when where which while who whom why will with would you your
yours use used using get gets make makes need needs want wants work works like explain tell know mean means example examples
difference between better best way ways thing things really much many one two`.split(/\s+/));

const stem = w => (w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
export const terms = text => new Set((String(text).toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter(w => !STOPWORDS.has(w) && !(w.length < 3 && !/\d/.test(w))).map(stem));

export function createIndex(cards) {
  const entries = cards.map(card => ({ card, title: terms(card.title), words: terms(`${card.title} ${card.text}`) }));
  const df = new Map();
  for (const e of entries) for (const w of e.words) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = w => Math.log(1 + entries.length / (df.get(w) ?? entries.length));
  return { entries, idf };
}

// Score: sum of the rarity of each query word the card contains; a word in the title counts half again.
// Keep cards scoring at least `relative` of the best card, at most k of them.
export function searchIndex({ entries, idf }, query, k = 3, relative = 0.5) {
  const q = terms(query);
  const scored = entries.map(e => ({ card: e.card, score: [...q].reduce((s, w) => s + (e.words.has(w) ? idf(w) * (e.title.has(w) ? 1.5 : 1) : 0), 0) }))
    .filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  return scored.filter(x => x.score >= scored[0].score * relative).slice(0, k).map(x => x.card);
}

export const search = (cards, query, k, relative) => searchIndex(createIndex(cards), query, k, relative);
