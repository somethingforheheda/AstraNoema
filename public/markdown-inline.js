// Auto-generated from web/markdown-inline.ts by ops/web-build.ts. Do not edit directly.
import {escapeText, safeURL} from './model.js'
function codeSpan(text) {
  let size = 1;
  for (const run of text.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1);
  const fence = "`".repeat(size);
  const pad = /^`|`$/.test(text) || text.startsWith(" ") && text.endsWith(" ") && text.trim() ? " " : "";
  return fence + pad + text + pad + fence;
}
function codeTokens(raw, protect) {
  if (!raw.includes("`")) return raw;
  const runs = Array.from(raw.matchAll(/`+/g), (m) => ({ at: m.index, size: m[0].length, close: -1 }));
  const next = /* @__PURE__ */ new Map();
  for (let i = runs.length - 1; i >= 0; i--) {
    runs[i].close = next.get(runs[i].size) ?? -1;
    next.set(runs[i].size, i);
  }
  let out = "", start = 0;
  for (let i = 0; i < runs.length; i++) {
    const { at, size, close } = runs[i];
    if (close < 0) continue;
    let value = raw.slice(at + size, runs[close].at);
    if (value.startsWith(" ") && value.endsWith(" ") && value.trim()) value = value.slice(1, -1);
    out += raw.slice(start, at) + protect("<code>" + escapeText(value) + "</code>");
    start = runs[close].at + size;
    i = close;
  }
  return out + raw.slice(start);
}
function linkTarget(text, start) {
  if (!/^https?:\/\//i.test(text.slice(start, start + 8))) return;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (/[\s\0<>]/.test(c)) return;
    if (c === "\\" && (text[i + 1] === "(" || text[i + 1] === ")")) {
      i++;
      continue;
    }
    if (c === "(") depth++;
    if (c !== ")") continue;
    if (depth) {
      depth--;
      continue;
    }
    const url = safeURL(text.slice(start, i).replace(/\\([()])/g, "$1"));
    if (url) return { end: i, url };
    return;
  }
}
function inlineMarkup(raw) {
  const tokens = [];
  const protect = (html) => "\0" + (tokens.push(html) - 1) + "\0";
  const format = (text2) => escapeText(text2).replace(/(^|[^*])\*(?![\s*])([^*]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>").replace(/\*\*(?!\s)([^*]*?[^\s*])\*\*/g, "<strong>$1</strong>").replace(/~~([^~]+)~~/g, "<s>$1</s>").replace(/\0(\d+)\0/g, (_, i) => tokens[Number(i)]);
  const text = codeTokens(raw.replaceAll("\0", "\uFFFD"), protect).replace(
    /(?<![\\$])\$(?![\s$])([^$\n\0]*?[^$\s\0])\$(?![\d$])/g,
    (_, formula) => protect('<span data-bl-equation="1">' + escapeText(formula) + "</span>")
  );
  const brackets = [];
  let out = "", start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && (text[i + 1] === "[" || text[i + 1] === "]")) {
      i++;
      continue;
    }
    if (c === "[") brackets.push(i);
    if (c !== "]" || !brackets.length) continue;
    const open = brackets.pop();
    if (text[i + 1] !== "(" || open + 1 === i) continue;
    const dest = linkTarget(text, i + 2);
    if (!dest) continue;
    const label = format(text.slice(open + 1, i).replace(/\\([\[\]])/g, "$1"));
    out += text.slice(start, open) + protect('<a href="' + escapeText(dest.url) + '">' + label + "</a>");
    i = dest.end;
    start = i + 1;
    brackets.length = 0;
  }
  return format(out + text.slice(start));
}
function encodeTableCell(text) {
  return text.replace(/\\|\||<br\s*\/?>/gi, "\\$&").replaceAll("\n", "<br>");
}
function markdownCells(row) {
  const text = row.trim().slice(1, -1);
  const fields = [];
  let value = "", start = 0;
  for (const m of text.matchAll(/\\(?:[\\|]|<br\s*\/?>)|<br\s*\/?>|\|/gi)) {
    value += text.slice(start, m.index);
    if (m[0] === "|") {
      fields.push(value);
      value = "";
    } else value += m[0][0] === "\\" ? m[0].slice(1) : "\n";
    start = m.index + m[0].length;
  }
  fields.push(value + text.slice(start));
  return fields.map((x) => x.replace(/^[ \t]+|[ \t]+$/g, ""));
}
export {codeSpan, encodeTableCell, inlineMarkup, markdownCells}
