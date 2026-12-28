// These identifiers, never arbitrary CSS from a page, cross the sync boundary.
export const pageFonts = [
  ['default', '默认', 'Default'],
  ['serif', '衬线', 'Serif'],
  ['mono', '等宽', 'Mono'],
  ['kai', '楷体', 'Kai'],
  ['fangsong', '仿宋', 'FangSong'],
  ['rounded', '圆体', 'Rounded'],
  ['hand', '手札体', 'Handwritten'],
  ['xingkai', '行楷', 'XingKai'],
  ['weibei', '魏碑', 'WeiBei'],
] as const

export type PageFont = typeof pageFonts[number][0]

export function pageFont(value: unknown): PageFont {
  return pageFonts.find(([id]) => id === value)?.[0] ?? 'default'
}
