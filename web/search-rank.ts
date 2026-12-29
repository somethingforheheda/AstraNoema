// Rank an exact phrase, including a single Han character or punctuation.
// Saturating term frequency avoids giving long repeated templates unlimited weight.
// Text and query are case-folded by the caller, so offsets use the same UTF-16 units.
export function phraseWeight(text: string, term: string, first: number) {
  if (!term || first < 0) return 0
  let count = 1, at = first
  while (count < 12 && (at = text.indexOf(term, at + term.length)) !== -1) count++
  return matchWeight(text.length, count, first)
}

export function matchWeight(size: number, count: number, first: number) {
  const length = Math.max(1, size)
  const penalty = .4 + .6 * Math.min(16, length / 800)
  return (count * 2.2) / (count + 1.2 * penalty) + .18 / (1 + first / 100)
}
