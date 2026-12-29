// Auto-generated from web/search-rank.ts by ops/web-build.ts. Do not edit directly.
function phraseWeight(text, term, first) {
  if (!term || first < 0) return 0;
  let count = 1, at = first;
  while (count < 12 && (at = text.indexOf(term, at + term.length)) !== -1) count++;
  return matchWeight(text.length, count, first);
}
function matchWeight(size, count, first) {
  const length = Math.max(1, size);
  const penalty = 0.4 + 0.6 * Math.min(16, length / 800);
  return count * 2.2 / (count + 1.2 * penalty) + 0.18 / (1 + first / 100);
}
export {matchWeight, phraseWeight}
