import { isRecord as record } from './values.ts'
import { isCollectionList, type CollectionRule } from '../web/collection-schema.ts'
/** Account-specific sidebar metadata travels independently of notebook revisions. */
export type Options = {
  limit?: number
  sort?: 'default' | 'edited' | 'title'
  source?: 'all' | 'mine' | 'others'
}
export type Tab = {
  id: string
  name: string
  shortcuts: string[]
  sections: string[]
  options: Record<string, Options>
}
export type Layout = { version: number; tabs: Tab[]; collections?: CollectionRule[] }

const list = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 25 && v.every(k => typeof k === 'string' && k.length > 0)

function isTab(tab: unknown): tab is Tab {
  if (!record(tab) || typeof tab.id !== 'string' || !tab.id ||
    typeof tab.name !== 'string' || !list(tab.shortcuts) || !list(tab.sections) ||
    !record(tab.options)) return false
  const sections = tab.sections
  return Object.entries(tab.options).every(([key, o]) =>
    sections.includes(key) && record(o) &&
    (o.limit === undefined || (typeof o.limit === 'number' && [0, 5, 10, 15, 20].includes(o.limit))) &&
    (o.sort === undefined || o.sort === 'default' || o.sort === 'edited' || o.sort === 'title') &&
    (o.source === undefined || o.source === 'all' || o.source === 'mine' || o.source === 'others'))
}

export function isLayout(value: unknown): value is Layout {
  return record(value) && typeof value.version === 'number' &&
    Number.isSafeInteger(value.version) && value.version >= 0 &&
    (value.collections === undefined || isCollectionList(value.collections)) &&
    Array.isArray(value.tabs) && value.tabs.length >= 1 && value.tabs.length <= 6 &&
    value.tabs.every(isTab) && new Set(value.tabs.map(tab => tab.id)).size === value.tabs.length
}
