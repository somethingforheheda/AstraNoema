/** One parser for the suggestion list, the send action and rendered mentions.
 * Positions are UTF-16 offsets, like the textarea's selectionStart/End. */
import type { Room } from './room-session'

export type Member = { id: string; name: string; tag: string; bot: boolean; avatar?: string }
export type Tag = { from: number; to: number; member: Member }

export function roomMembers(room: Room) {
  const humans = room.people.filter(p => !p.pending)
  const names = new Set(humans.map(p => p.name.toLowerCase()))
  // A human can share a display name with a Bot. A hand-typed ambiguous
  // mention should never spend the sender's model quota.
  const bots: Member[] = room.bots.map(b => {
    let tag = b.name
    while (names.has(tag.toLowerCase())) tag += '（Bot）'
    names.add(tag.toLowerCase())
    return { id: b.id, name: b.name, avatar: b.avatar, bot: true, tag }
  })
  return [...bots, ...humans.map(p => ({ id: p.id, name: p.name, bot: false, tag: p.name }))]
}

function trigger(text: string, at: number) {
  // No space is needed after Chinese text or punctuation. Leave the local
  // part of an email address alone.
  return at === 0 || text[at] === '＠' || !/[a-zA-Z0-9_]/.test(text[at - 1])
}

const endsTag = (next: string | undefined) => !next || /[\s@＠\p{P}\p{S}]/u.test(next)
export function mentions(text: string, members: Member[]) {
  const tags: Tag[] = []
  const byLength = [...members].sort((a, b) => b.tag.length - a.tag.length)
  let end = 0
  for (const match of text.matchAll(/[@＠]/g)) {
    const from = match.index
    if (from < end || (!trigger(text, from) && from !== end)) continue
    const member = byLength.find(m => {
      const to = from + 1 + m.tag.length
      return endsTag(text[to]) && text.slice(from + 1, to).toLowerCase() === m.tag.toLowerCase()
    })
    if (member) {
      end = from + 1 + member.tag.length
      tags.push({ from, to: end, member })
    }
  }
  return tags
}

export function queryAt(text: string, caret: number, members: Member[]) {
  const prefix = text.slice(0, caret)
  const from = Math.max(prefix.lastIndexOf('@'), prefix.lastIndexOf('＠'))
  // Even after a number or an English word, typing @ should immediately
  // offer names. Selecting one inserts a separator when needed. Passive
  // parsing of pasted addresses still excludes email via trigger().
  if (from < 0) return
  const term = prefix.slice(from + 1).toLowerCase()
  if (term.length > 100 || /[\r\n]/.test(term) || term.trim() !== term) return
  const choices = members.filter(m => m.name.toLowerCase().includes(term) || m.tag.toLowerCase().includes(term))
  if (!choices.length) return
  // Editing inside an existing tag replaces the whole name. Typing @ in
  // front of unrelated text must leave the following sentence intact.
  const existing = mentions(text, members).find(t => t.from === from)
  return { from, to: Math.max(caret, existing?.to ?? caret), choices }
}
