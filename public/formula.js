// Auto-generated from web/formula.ts by ops/web-build.ts. Do not edit directly.
import {pageReference, personReference, isStyledText, functionNames, compileFormula, compileFormulaAstOnly, executeBytecode, parseFormulaAst, tokenizeFormula, analyzeFormula, functionCatalog, getFunctionMeta, registerFormulaFunction, getFormulaGraph, getCachedComputed, setCachedComputed, invalidateFormulaRecord, invalidateFormulaDatabase, invalidateCrossDatabaseDependents, inspectFormulaCaret} from './db-formula.js'
function renameFormulaReferences(source, tables, host, target, old, next) {
  if (!source.includes(old) && !source.includes("\\")) return source;
  let parsed;
  try {
    parsed = parseFormulaAst(source);
  } catch {
    return source;
  }
  const edits = [];
  const quoted = JSON.stringify(next);
  const prop = (table, key, token, kind) => {
    if (table === target && key === old) {
      if (kind === "member") {
        const last = parsed.tokens.find((t) => t.end === token.end || t.start >= token.target.end && t.end <= token.end && t.raw === key);
        if (last) edits.push({ start: last.start, end: last.end, text: "prop(" + quoted + ")" });
      } else edits.push({ start: token.start, end: token.end, text: kind === "bare" ? "prop(" + quoted + ")" : quoted });
    }
    const c = table?.columns.find((c2) => c2.name === key);
    return c?.type === "relation" && c.target ? tables[c.target] : void 0;
  };
  function walk(node, scope) {
    if (!node) return;
    const name = node.name || "", args = node.args || [];
    if (node.type === "ident") return scope.has(name) ? scope.get(name) : prop(host, name, node, "bare");
    if (node.type === "memberProp") return prop(walk(node.target, scope), node.propName, node, "member");
    if (node.type === "call") {
      const key = args.at(-1);
      if (name === "prop" && typeof key?.value === "string" && (args.length === 1 || args.length === 2))
        return prop(args.length === 1 ? host : walk(args[0], scope), key.value, key, "quoted");
      if (name === "let" || name === "lets") {
        const local = new Map(scope);
        for (let i = 0; i + 1 < args.length; i += 2) local.set(args[i].name, walk(args[i + 1], local));
        return walk(key, local);
      }
      const table = walk(args[0], scope);
      if (["map", "filter", "find", "findIndex", "every", "some"].includes(name)) {
        const result = walk(args[1], new Map(scope).set("current", table).set("index", void 0));
        return name === "map" ? result : name === "filter" || name === "find" ? table : void 0;
      }
      for (const item of args.slice(1)) walk(item, scope);
      if (["first", "last", "at", "slice", "unique", "flat", "sort", "reverse"].includes(name)) return table;
      return;
    }
    for (const child of [node.arg, node.left, node.right, node.cond, node.yes, node.no, ...node.items || []]) walk(child, scope);
  }
  walk(parsed.ast || void 0, /* @__PURE__ */ new Map());
  for (const e of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, e.start) + e.text + source.slice(e.end);
  return source;
}
export {analyzeFormula, compileFormula, compileFormulaAstOnly, executeBytecode, functionCatalog, functionNames, getCachedComputed, getFormulaGraph, getFunctionMeta, inspectFormulaCaret, invalidateCrossDatabaseDependents, invalidateFormulaDatabase, invalidateFormulaRecord, isStyledText, pageReference, parseFormulaAst, personReference, registerFormulaFunction, renameFormulaReferences, setCachedComputed, tokenizeFormula}
