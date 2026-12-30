// The browser cache already holds the authorized page. Store a lossy position
// filter next to that row, not a second normalized copy of its contents. Each
// adjacent pair of bytes represents a folded UTF-16 bigram, including across
// Han, ASCII and punctuation boundaries. A single unit works the same way.
// Ambiguous hits always require current page text before they can be shown.
export const searchFormat = 3
export const positionLimit = 256 * 1024
const dictionaryLimit = 64
const repeated = 0x20000

export function positions(folded: string, dictionary?: Int32Array) {
  // Keep this a one-byte string: indexOf can check a whole chain of adjacent
  // bigrams in native code and a match has the same UTF-16 offset as its source.
  let result = ''
  const codes: number[] = []
  for (let i = 0; i < folded.length; i++) {
    const code = folded.charCodeAt(i)
    const byte = Math.imul(code, 0x9e3779b1) >>> 24
    codes.push(byte)
    if (dictionary) {
      const old = dictionary[byte]
      // Positive entries are unique within this page. A collision retires
      // the bucket for its entire lifetime, even after another repetition.
      if (!old) dictionary[byte] = code + 1
      else if (old > 0) dictionary[byte] = (old & ~repeated) === code + 1 ? old | repeated : -1
    }
    if (codes.length === 4096) {
      result += String.fromCharCode(...codes)
      codes.length = 0
    }
  }
  return result + String.fromCharCode(...codes)
}

// A checksum catches damaged rows and swapped page/version tags. The actual
// permission checks belong to the online snapshot and the live editor.
function checksum(text: string, state: number, start = 0) {
  for (let i = start; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619)
  return state >>> 0
}
export function positionScope(key: string, generation: string, access: number) {
  return checksum(JSON.stringify([searchFormat, key, generation, access]), 2166136261)
}
function tag(scope: number, id: string, version: number, value: string, start: number) {
  const seed = Math.imul(scope ^ version, 16777619) ^ Math.floor(version / 0x100000000)
  return checksum(value, checksum(id, seed), start)
}
export function encodePositions(scope: number, id: string, version: number, text: string) {
  if (!text || text.length > positionLimit) return
  const folded = text.toLowerCase()
  if (folded.length > positionLimit) return
  const dictionary = new Int32Array(256)
  const bytes = positions(folded, dictionary)
  // Common CJK terms shouldn't need every document body. Certify repeated
  // units only when the page contained exactly one unit for that byte.
  const limit = Math.min(dictionaryLimit, folded.length >>> 3)
  const tokens: number[] = []
  for (let i = 0; i < dictionary.length && tokens.length < 2 * limit; i++) {
    if (dictionary[i] <= repeated) continue
    const code = (dictionary[i] & ~repeated) - 1
    tokens.push(code >>> 8, code & 255)
  }
  const data = String.fromCharCode(tokens.length, ...tokens) + bytes
  const n = tag(scope, id, version, data, 0)
  return String.fromCharCode(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255) + data
}
export function decodePositions(scope: number, id: string, version: number, data: unknown) {
  if (typeof data !== 'string' || data.length < 6 || data.length > positionLimit + 5 + 2 * dictionaryLimit) return
  const size = data.charCodeAt(4)
  if (size % 2 || size > 2 * dictionaryLimit || size + 5 >= data.length) return
  // Keep the original flat string for the structured clone to the worker.
  const stored = ((data.charCodeAt(0) << 24) | (data.charCodeAt(1) << 16) |
    (data.charCodeAt(2) << 8) | data.charCodeAt(3)) >>> 0
  if (tag(scope, id, version, data, 4) === stored) return data
}
export function openPositions(value: string) {
  const end = value.charCodeAt(4) + 5
  const terms: number[] = []
  for (let i = 5; i < end; i += 2)
    terms.push((value.charCodeAt(i) << 8) | value.charCodeAt(i + 1))
  return { known: String.fromCharCode(...terms), bytes: value.slice(end) }
}
export function exactTerm(known: string, term: string) {
  // Long phrases are selective already. Bound the per-hit dictionary scan.
  if (term.length > 24) return false
  for (let i = 0; i < term.length; i++) if (!known.includes(term[i])) return false
  return true
}

export type SearchSnapshot = {
  name: string
  // Bound to one team instance. The cached page object must still be the
  // one installed from the freshly authorized response.
  read: (page: { id: string }, version: number) => string | undefined
}
