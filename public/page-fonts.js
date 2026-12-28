// Auto-generated from web/page-fonts.ts by ops/web-build.ts. Do not edit directly.
const pageFonts = [
  ["default", "\u9ED8\u8BA4", "Default"],
  ["serif", "\u886C\u7EBF", "Serif"],
  ["mono", "\u7B49\u5BBD", "Mono"],
  ["kai", "\u6977\u4F53", "Kai"],
  ["fangsong", "\u4EFF\u5B8B", "FangSong"],
  ["rounded", "\u5706\u4F53", "Rounded"],
  ["hand", "\u624B\u672D\u4F53", "Handwritten"],
  ["xingkai", "\u884C\u6977", "XingKai"],
  ["weibei", "\u9B4F\u7891", "WeiBei"]
];
function pageFont(value) {
  return pageFonts.find(([id]) => id === value)?.[0] ?? "default";
}
export {pageFont, pageFonts}
