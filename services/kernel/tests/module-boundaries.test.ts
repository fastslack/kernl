import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";

// Runtime edges are reviewed here. Type-only references are erased by the compiler.
const allowed: Record<string, string[]> = {
  agents: ["attachments", "meta", "panels", "provenance"],
  brain: ["provenance"],
  chat: ["attachments"],
  dashboard: ["agents", "config", "skills"],
  "graph-query": ["brain"],
  marketplace: ["extensions", "store"],
  store: ["agents", "extensions"],
};

function runtimeSource(node: ts.Node): string | undefined {
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const arg = node.arguments[0];
    if (arg && ts.isStringLiteral(arg)) return arg.text;
  }
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return;
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (clause?.isTypeOnly) return;
  const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
  if (names && "elements" in names && names.elements.length && !(ts.isImportDeclaration(node) && node.importClause?.name)
      && names.elements.every(el => el.isTypeOnly)) return;
  if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) return node.moduleSpecifier.text;
}

test("runtime module dependencies stay explicit and acyclic", () => {
  const root = resolve(import.meta.dirname, "../src/modules");
  const edges = new Map<string, Set<string>>();
  const violations: string[] = [];
  for (const file of readdirSync(root, { recursive: true }) as string[]) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const from = file.split(/[\\/]/)[0];
    const path = resolve(root, file);
    const tree = ts.createSourceFile(file, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      const source = runtimeSource(node);
      if (source?.startsWith(".")) {
        const to = relative(root, resolve(dirname(path), source)).split(/[\\/]/)[0];
        if (to !== ".." && from !== to) {
          if (!allowed[from]?.includes(to)) violations.push(file + " imports " + source);
          if (!edges.has(from)) edges.set(from, new Set());
          edges.get(from)!.add(to);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  expect(violations).toEqual([]);
  const done = new Set<string>();
  function check(name: string, path: string[]) {
    if (done.has(name)) return;
    if (path.includes(name)) throw Error([...path, name].join(" -> "));
    for (const next of edges.get(name) ?? []) check(next, [...path, name]);
    done.add(name);
  }
  for (const name of edges.keys()) check(name, []);
});
