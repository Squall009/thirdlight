#!/usr/bin/env node
/**
 * Who imports the files the voxel world retires. The retiring set is written
 * down by hand in RETIRING_FILE, by the group whose removal deletes it; a
 * removal deletes exactly its group's files, so before it runs every importer
 * of those files must either be retiring itself or be a staying file whose
 * import line that removal cuts (it serves only the retired system: a barrel
 * line, a block-only branch, a menu entry). Those staying importers are listed
 * in the same file under `cuts`, by group, so a removal knows the staying
 * files it edits; the list only shrinks.
 *
 * The groups are removed in the order the file lists them, so a file of a
 * later group that imports an earlier group's file is on the earlier group's
 * cut list too (the earlier removal edits it, though it goes later).
 *
 * An import is followed to the file that defines each name, through package
 * barrels (`@thirdlight/x`, `export * from`), so a staying file that takes a
 * shared helper through a barrel is caught the same as a relative import.
 * Dynamic imports, worker URLs (`new URL('./x', import.meta.url)`), `vi.mock`
 * paths and path strings in build scripts count as imports.
 *
 * Prints each staying importer that is neither retiring nor on its group's cut
 * list (it must be none: a shared piece still lives in a retiring file), and
 * cut-list entries that no longer import anything retiring (drop them with
 * --update).
 *
 * Usage: node tools/retiring-importers.mjs            (check; exit 1 on an importer outside the set)
 *        node tools/retiring-importers.mjs --list     (every retiring file with its importers and names)
 *        node tools/retiring-importers.mjs --files    (the retiring files by group, with their own tests)
 *        node tools/retiring-importers.mjs --update   (drop cut entries that are gone; never adds)
 *        node tools/retiring-importers.mjs --baseline (rewrite the cut lists from today's imports)
 */

import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

/** The retiring files and the staying importers each removal cuts, relative to the workspace root. */
export const RETIRING_FILE = 'tools/retiring-files.json';

const SOURCE_RE = /\.(?:ts|tsx|mjs|js|cjs)$/;
const EXTENSIONS = ['.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx'];

/** The files scanned: every tracked source under the packages' sources, tests and tools. */
export function scannedFiles(root) {
  const out = execFileSync('git', ['ls-files', '--', 'packages', 'tests', 'tools'], { cwd: root, encoding: 'utf8' });
  return out
    .split('\n')
    .filter((f) => SOURCE_RE.test(f) && !f.endsWith('.d.ts'))
    .filter((f) => !f.startsWith('packages/') || /^packages\/[^/]+\/src\//.test(f))
    .filter((f) => existsSync(join(root, f)));
}

/** The package name → { exports map, folder } of every workspace package. */
function packageTable(root) {
  const table = new Map();
  const dirs = execFileSync('git', ['ls-files', '--', 'packages/*/package.json'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const pj of dirs) {
    const json = JSON.parse(readFileSync(join(root, pj), 'utf8'));
    const dir = posix.dirname(pj);
    const exp = json.exports ?? { '.': json.main ?? './src/index.ts' };
    table.set(json.name, { dir, exports: typeof exp === 'string' ? { '.': exp } : exp });
  }
  return table;
}

function scriptKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.(?:js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * One file's module facts: `imports` ([{ spec, names|null, line }]: names
 * null for a namespace, side-effect or dynamic import), `reexports` ([{ spec,
 * names: [[exported, imported]] | null }]: null for `export *`), `locals` (names
 * it exports from its own declarations) and `paths` (string literals that name
 * a source path, for build scripts).
 */
export function moduleFacts(text, file) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const imports = [];
  const reexports = [];
  const locals = new Set();
  const paths = [];
  const exported = (node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const clause = st.importClause;
      if (!clause) imports.push({ spec, names: null, line: lineOf(st) });
      else {
        const names = [];
        if (clause.name) names.push('default');
        const nb = clause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) imports.push({ spec, names: null, line: lineOf(st) });
        else if (nb) for (const el of nb.elements) names.push((el.propertyName ?? el.name).text);
        if (names.length > 0) imports.push({ spec, names, line: lineOf(st) });
      }
    } else if (ts.isExportDeclaration(st)) {
      if (st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text;
        if (!st.exportClause) reexports.push({ spec, names: null, line: lineOf(st) });
        else if (ts.isNamespaceExport(st.exportClause)) reexports.push({ spec, names: [[st.exportClause.name.text, '*']], line: lineOf(st) });
        else reexports.push({ spec, names: st.exportClause.elements.map((el) => [el.name.text, (el.propertyName ?? el.name).text]), line: lineOf(st) });
      } else if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) locals.add(el.name.text);
      }
    } else if (ts.isExportAssignment(st)) locals.add('default');
    else if (exported(st)) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) locals.add(d.name.text);
          else for (const el of d.name.elements ?? []) if (el.name && ts.isIdentifier(el.name)) locals.add(el.name.text);
        }
      } else if (st.name && ts.isIdentifier(st.name)) {
        const isDefault = (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
        locals.add(isDefault ? 'default' : st.name.text);
      }
    }
  }
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const arg = node.arguments[0];
      const literal = arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) ? arg.text : null;
      if (literal !== null) {
        if (callee.kind === ts.SyntaxKind.ImportKeyword) imports.push({ spec: literal, names: null, line: lineOf(node) });
        else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'vi' && /^(?:mock|doMock|importActual|importMock)$/.test(callee.name.text)) {
          imports.push({ spec: literal, names: null, line: lineOf(node) });
        }
      }
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
      const arg = node.arguments?.[0];
      if (arg && ts.isStringLiteral(arg) && arg.text.startsWith('.')) imports.push({ spec: arg.text, names: null, line: lineOf(node) });
    } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /(?:^|\/)(?:packages|tests|tools)\/[\w./-]+\.(?:ts|tsx|mjs|js)$/.test(node.text)) {
      paths.push({ path: node.text.replace(/^.*?((?:packages|tests|tools)\/)/, '$1'), line: lineOf(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { imports, reexports, locals, paths };
}

/** The import graph of the scanned files: a resolver from (file, name) to the defining file. */
export function importGraph(root, files = scannedFiles(root)) {
  const known = new Set(files);
  const packages = packageTable(root);
  const facts = new Map();
  const factsOf = (file) => {
    if (!facts.has(file)) facts.set(file, moduleFacts(readFileSync(join(root, file), 'utf8'), file));
    return facts.get(file);
  };
  const withExtension = (base) => {
    const bare = base.replace(/\.(?:js|mjs|ts|tsx)$/, '');
    for (const cand of [base, ...EXTENSIONS.map((e) => bare + e)]) if (known.has(cand)) return cand;
    return null;
  };
  const resolveSpec = (from, spec) => {
    if (spec.startsWith('.')) return withExtension(posix.normalize(posix.join(posix.dirname(from), spec)));
    const m = /^(@[^/]+\/[^/]+)(\/.*)?$/.exec(spec);
    if (!m) return null;
    const pkg = packages.get(m[1]);
    if (!pkg) return null;
    const target = pkg.exports[m[2] ? `.${m[2]}` : '.'];
    const path = typeof target === 'string' ? target : target?.import ?? target?.default;
    return path ? withExtension(posix.normalize(posix.join(pkg.dir, path))) : null;
  };
  const definerMemo = new Map();
  /** The file that defines `name` as exported by `file` (null: not found). */
  const definer = (file, name, seen = new Set()) => {
    const key = `${file}\0${name}`;
    if (definerMemo.has(key)) return definerMemo.get(key);
    if (seen.has(key)) return null;
    seen.add(key);
    const f = factsOf(file);
    let found = null;
    if (f.locals.has(name)) found = file;
    for (const re of f.reexports) {
      if (found) break;
      const target = resolveSpec(file, re.spec);
      if (!target) continue;
      if (re.names === null) {
        if (name !== 'default') found = definer(target, name, seen);
      } else {
        const hit = re.names.find(([exp]) => exp === name);
        if (hit) found = hit[1] === '*' ? target : definer(target, hit[1], seen) ?? target;
      }
    }
    definerMemo.set(key, found);
    return found;
  };
  return { files, factsOf, resolveSpec, definer };
}

/**
 * Every edge into a retiring file: `[{ from, to, names, line }]`. `from` may be
 * retiring too. A barrel's `export *` of a retiring file is an edge from the
 * barrel; an import through a barrel is an edge to the file that defines the
 * name (the barrels on the way are not importers of it).
 */
export function retiringEdges(root, retiring) {
  const graph = importGraph(root);
  const edges = new Map();
  const add = (from, to, name, line) => {
    if (!retiring.has(to) || from === to) return;
    const key = `${from}\0${to}`;
    if (!edges.has(key)) edges.set(key, { from, to, names: new Set(), line });
    if (name) edges.get(key).names.add(name);
  };
  for (const file of graph.files) {
    const f = graph.factsOf(file);
    for (const imp of f.imports) {
      const target = graph.resolveSpec(file, imp.spec);
      if (!target) continue;
      if (imp.names === null) add(file, target, null, imp.line);
      else for (const name of imp.names) add(file, graph.definer(target, name) ?? target, name, imp.line);
    }
    for (const re of f.reexports) {
      const target = graph.resolveSpec(file, re.spec);
      if (!target) continue;
      if (re.names === null) add(file, target, '*', re.line);
      else for (const [, name] of re.names) add(file, name === '*' ? target : graph.definer(target, name) ?? target, name, re.line);
    }
    for (const p of f.paths) add(file, p.path, null, p.line);
  }
  return [...edges.values()].map((e) => ({ ...e, names: [...e.names].sort() })).sort((a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from));
}

/** The retiring set: { groups: { name: { item, files, tests } }, cuts: { name: [file] } }. */
export function readRetiring(root) {
  const json = JSON.parse(readFileSync(join(root, RETIRING_FILE), 'utf8'));
  const groupOf = new Map();
  for (const [group, g] of Object.entries(json.groups)) for (const f of [...g.files, ...g.tests]) groupOf.set(f, group);
  return { json, groupOf };
}

/**
 * The check: the importers outside the retiring set that are not on the
 * imported file's group's cut list (`outside`), listed files that do not
 * exist (`missing`), and cut entries that no longer import their group
 * (`stale`).
 */
export function checkRetiring(root) {
  const { json, groupOf } = readRetiring(root);
  const missing = [...groupOf.keys()].filter((f) => !existsSync(join(root, f)));
  const edges = retiringEdges(root, new Set(groupOf.keys()));
  const order = new Map(Object.keys(json.groups).map((g, i) => [g, i]));
  // Staying importers, and a later group's files importing an earlier group's.
  const staying = edges.filter((e) => !groupOf.has(e.from) || order.get(groupOf.get(e.from)) > order.get(groupOf.get(e.to)));
  const cutBy = new Map(Object.entries(json.cuts ?? {}).map(([g, list]) => [g, new Set(list)]));
  const outside = staying.filter((e) => !cutBy.get(groupOf.get(e.to))?.has(e.from));
  const live = new Set(staying.map((e) => `${groupOf.get(e.to)}\0${e.from}`));
  const stale = Object.entries(json.cuts ?? {}).flatMap(([g, list]) => list.filter((f) => !live.has(`${g}\0${f}`)).map((f) => ({ group: g, file: f })));
  return { json, groupOf, edges, staying, outside, missing, stale };
}

function writeJson(root, json) {
  writeFileSync(join(root, RETIRING_FILE), `${JSON.stringify(json, null, 2)}\n`);
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const args = new Set(process.argv.slice(2));
  const res = checkRetiring(root);
  const { json, groupOf } = res;
  if (args.has('--files')) {
    for (const [group, g] of Object.entries(json.groups)) {
      console.log(`## ${group} (${g.item}): ${g.files.length} files, ${g.tests.length} tests`);
      for (const f of g.files) console.log(`  ${f}`);
      for (const f of g.tests) console.log(`  ${f}  (test)`);
    }
    return;
  }
  if (args.has('--list')) {
    let last = '';
    for (const e of res.edges) {
      if (e.to !== last) console.log(`${e.to}  [${groupOf.get(e.to)}]`);
      last = e.to;
      const tag = res.staying.includes(e) ? (groupOf.has(e.from) ? `CUT later ${groupOf.get(e.from)}` : 'STAYING') : `retiring ${groupOf.get(e.from)}`;
      console.log(`    <- ${e.from}:${e.line}  (${tag})  ${e.names.join(', ')}`);
    }
    return;
  }
  if (args.has('--baseline')) {
    const cuts = {};
    for (const group of Object.keys(json.groups)) cuts[group] = [...new Set(res.staying.filter((e) => groupOf.get(e.to) === group).map((e) => e.from))].sort();
    writeJson(root, { ...json, cuts });
    console.log(`retiring-importers: cut lists rewritten (${Object.entries(cuts).map(([g, l]) => `${g} ${l.length}`).join(', ')}).`);
    return;
  }
  if (args.has('--update')) {
    const gone = new Set(res.stale.map((s) => `${s.group}\0${s.file}`));
    const cuts = Object.fromEntries(Object.entries(json.cuts ?? {}).map(([g, list]) => [g, list.filter((f) => !gone.has(`${g}\0${f}`))]));
    writeJson(root, { ...json, cuts });
    console.log(`retiring-importers: ${gone.size} cut entr${gone.size === 1 ? 'y' : 'ies'} dropped.`);
    return;
  }
  let bad = false;
  for (const f of res.missing) {
    bad = true;
    console.error(`${f}: listed as retiring but not found`);
  }
  for (const e of res.outside) {
    bad = true;
    console.error(`${e.from}:${e.line} imports ${e.to} [${groupOf.get(e.to)}]: ${e.names.join(', ') || '(module)'} — move the shared piece out of the retiring file, or cut the import`);
  }
  for (const s of res.stale) {
    bad = true;
    console.error(`${s.file}: on the ${s.group} cut list but imports nothing of it; run node tools/retiring-importers.mjs --update`);
  }
  const counts = Object.entries(json.groups).map(([g, v]) => `${g} ${v.files.length}+${v.tests.length} tests`).join(', ');
  const cutCounts = Object.entries(json.cuts ?? {}).map(([g, l]) => `${g} ${l.length}`).join(', ');
  if (bad) process.exit(1);
  console.log(`retiring-importers: OK — importers outside the retiring set and its cut lists: none. Retiring: ${counts}. Staying files each removal cuts an import from: ${cutCounts}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
