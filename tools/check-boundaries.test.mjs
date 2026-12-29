/**
 * Check tool test suite — the boundary check ("per-edge negative fixtures
 * in the check tool's test suite"). Runs the boundary check against
 * temporary fixture workspaces in the OS temp dir; every forbidden edge has a negative fixture, and the
 * allowed edges have positive fixtures.
 */

import { afterEach, describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  checkWorkspace,
  checkVocabulary,
  extractSpecifiers,
  vocabularyHits,
  UNITS,
  NODE_SIDE_ALLOWED,
  LEAF_UNIT,
  VOCABULARY_ALLOWLIST,
} from './check-boundaries.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'tl-boundaries-'));
  roots.push(root);
  mkdirSync(join(root, 'packages'), { recursive: true });
  return root;
}

function runBoundaryCLI(root) {
  return spawnSync(process.execPath, [fileURLToPath(new URL('./check-boundaries.mjs', import.meta.url))],
    { cwd: root, encoding: 'utf8' });
}

/** Create a fixture package with an exports map, src files, and optional declared deps. */
function addPkg(
  root,
  name,
  {
    exports = { '.': './src/index.ts' },
    files = { 'src/index.ts': 'export const ok = true;\n' },
    dependencies = {},
    devDependencies = {},
  } = {},
) {
  const dir = join(root, 'packages', name);
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: `@thirdlight/${name}`,
        version: '0.0.0',
        private: true,
        exports,
        dependencies,
        devDependencies,
      },
      null,
      2,
    ),
  );
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
}

function firstViolation(result, rule) {
  return result.violations.find((v) => v.rule === rule);
}

describe('check 1 — static import graph', () => {
  it('passes on an empty workspace (no implemented packages yet)', () => {
    const r = checkWorkspace(makeRoot());
    expect(r.violations).toEqual([]);
    expect(r.packages).toEqual([]);
  });

  it('allows the node-side allowed edges (positive fixtures)', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, 'commands', {
      files: {
        'src/index.ts':
          "import { x } from '@thirdlight/project-model';\nexport { x };\n",
      },
    });
    addPkg(root, 'three-adapter', {
      files: { 'src/index.ts': "import * as THREE from 'three';\nexport const Scene = THREE.Scene;\n" },
    });
    addPkg(root, 'workspace', {
      files: {
        'src/index.ts':
          "import fs from 'node:fs';\nimport '@thirdlight/commands';\nexport const f = fs;\n",
      },
    });
    addPkg(root, 'backend', {
      files: {
        'src/index.ts':
          "import http from 'node:http';\nimport { WebSocketServer } from 'ws';\nimport { s } from '@thirdlight/workspace';\nimport { t } from '@thirdlight/protocol';\nimport { e } from '@thirdlight/exporter';\nexport const x = [http, WebSocketServer, s, t, e];\n",
      },
    });
    addPkg(root, 'exporter');
    addPkg(root, 'protocol');
    const r = checkWorkspace(root);
    expect(r.violations).toEqual([]);
  });

  it('restricts three-adapter to the approved three subpaths', () => {
    const root = makeRoot();
    addPkg(root, 'three-adapter', {
      files: {
        'src/index.ts':
          "import * as THREE from 'three';\n" +
          "import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';\n" +
          "import { AnimationMixer } from 'three';\n" +
          'export const x = [THREE, GLTFLoader, AnimationMixer];\n',
      },
    });
    expect(checkWorkspace(root).violations).toEqual([]);

    const bad = makeRoot();
    addPkg(bad, 'three-adapter', {
      files: {
        'src/index.ts': "import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';\nexport const c = OrbitControls;\n",
      },
    });
    const v = checkWorkspace(bad).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('external-subpath-forbidden');
    expect(v[0].file).toBe('packages/three-adapter/src/index.ts');
    expect(v[0].line).toBe(1);
    expect(v[0].message).toContain('examples/jsm');

    // Other packages keep their own allowed external edges (no incidental change).
    const editor = makeRoot();
    addPkg(editor, 'editor', {
      files: { 'src/index.ts': "import * as THREE from 'three';\nexport const s = THREE.Scene;\n" },
    });
    expect(checkWorkspace(editor).violations).toEqual([]);
  });

  it('fails runtime → three (forbidden)', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      files: { 'src/index.ts': "import * as THREE from 'three';\nexport const c = new THREE.Color();\n" },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('forbidden-external');
    expect(v[0].file).toBe('packages/runtime/src/index.ts');
    expect(v[0].line).toBe(1);
  });

  it('fails runtime → Node builtins (bare and node: forms)', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      files: {
        'src/index.ts':
          "import fs from 'fs';\nimport crypto from 'node:crypto';\nexport const x = [fs, crypto];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'node-builtin-forbidden')).toBe(true);
    expect(vs.map((v) => v.line).sort()).toEqual([1, 2]);
  });

  it('fails runtime → commands | workspace (forbidden edges)', () => {
    const root = makeRoot();
    addPkg(root, 'commands');
    addPkg(root, 'workspace');
    addPkg(root, 'runtime', {
      files: {
        'src/index.ts':
          "import { apply } from '@thirdlight/commands';\nimport { openWorkspaceService } from '@thirdlight/workspace';\nexport const x = [apply, openWorkspaceService];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'forbidden-edge')).toBe(true);
  });

  it('fails three-adapter → backend (forbidden edge)', () => {
    const root = makeRoot();
    addPkg(root, 'backend', {
      exports: { '.': './src/index.ts', './services': './src/services.ts' },
      files: {
        'src/index.ts': 'export const server = true;\n',
        'src/services.ts': 'export const services = true;\n',
      },
    });
    addPkg(root, 'three-adapter', {
      files: { 'src/index.ts': "import { services } from '@thirdlight/backend/services';\nexport const x = services;\n" },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('forbidden-edge');
  });

  it('fails editor → workspace and editor → backend (the editor talks to the backend only over HTTP/WS)', () => {
    const root = makeRoot();
    addPkg(root, 'workspace');
    addPkg(root, 'backend', {
      exports: { '.': './src/index.ts', './services': './src/services.ts' },
      files: {
        'src/index.ts': 'export const server = true;\n',
        'src/services.ts': 'export const services = true;\n',
      },
    });
    addPkg(root, 'editor', {
      files: {
        'src/index.ts':
          "import { openWorkspaceService } from '@thirdlight/workspace';\nimport { services } from '@thirdlight/backend/services';\nexport const x = [openWorkspaceService, services];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'forbidden-edge')).toBe(true);
  });

  it('fails backend → editor (serving the static bundle ≠ importing editor code)', () => {
    const root = makeRoot();
    addPkg(root, 'editor');
    addPkg(root, 'backend', {
      files: { 'src/index.ts': "import { App } from '@thirdlight/editor';\nexport const x = App;\n" },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('forbidden-edge');
  });

  it('fails mcp-adapter → backend root subpath, allows the /services subpath only', () => {
    const root = makeRoot();
    addPkg(root, 'backend', {
      exports: { '.': './src/index.ts', './services': './src/services.ts' },
      files: {
        'src/index.ts': 'export const server = true;\n',
        'src/services.ts': 'export const services = true;\n',
      },
    });
    addPkg(root, 'mcp-adapter', {
      files: {
        'src/bad.ts': "import { server } from '@thirdlight/backend';\nexport const s = server;\n",
        'src/good.ts': "import { services } from '@thirdlight/backend/services';\nexport const g = services;\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('backend-services-only');
    expect(vs[0].file).toBe('packages/mcp-adapter/src/bad.ts');
  });

  it('fails mcp-adapter → workspace (no alternate mutation engine)', () => {
    const root = makeRoot();
    addPkg(root, 'workspace');
    addPkg(root, 'mcp-adapter', {
      files: { 'src/index.ts': "import { openWorkspaceService } from '@thirdlight/workspace';\nexport const x = openWorkspaceService;\n" },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('forbidden-edge');
  });

  it('fails exporter → backend and exporter → editor', () => {
    const root = makeRoot();
    addPkg(root, 'backend', {
      exports: { '.': './src/index.ts', './services': './src/services.ts' },
      files: {
        'src/index.ts': 'export const server = true;\n',
        'src/services.ts': 'export const services = true;\n',
      },
    });
    addPkg(root, 'editor');
    addPkg(root, 'exporter', {
      files: {
        'src/index.ts':
          "import { services } from '@thirdlight/backend/services';\nimport { App } from '@thirdlight/editor';\nexport const x = [services, App];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'forbidden-edge')).toBe(true);
  });

  it('fails a specifier reaching a non-exported subpath (internal files unreachable)', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { exports: { '.': './src/index.ts' } });
    addPkg(root, 'commands', {
      files: {
        'src/index.ts':
          "import { hiddenThing } from '@thirdlight/project-model/internal';\nexport const x = hiddenThing;\n",
      },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('non-exported-subpath');
    expect(v[0].file).toBe('packages/commands/src/index.ts');
  });

  it('fails an import of a not-yet-implemented unit (created only when implemented)', () => {
    const root = makeRoot();
    addPkg(root, 'commands', {
      files: { 'src/index.ts': "import { App } from '@thirdlight/editor';\nexport const x = App;\n" },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('unimplemented-unit');
  });

  it('fails a relative import that escapes into another package', () => {
    const root = makeRoot();
    addPkg(root, 'protocol');
    addPkg(root, 'runtime', {
      files: { 'src/index.ts': "import { s } from '../../protocol/src/index';\nexport const x = s;\n" },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('cross-package-internal');
  });

  it('fails react/react-dom outside editor (React scope rules)', () => {
    const root = makeRoot();
    addPkg(root, 'three-adapter', {
      files: { 'src/index.ts': "import React from 'react';\nimport { createRoot } from 'react-dom';\nexport const x = [React, createRoot];\n" },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'react-outside-editor')).toBe(true);
  });

  it('allows react/react-dom in editor', () => {
    const root = makeRoot();
    addPkg(root, 'editor', {
      files: { 'src/index.ts': "import React from 'react';\nimport { createRoot } from 'react-dom';\nexport const x = [React, createRoot];\n" },
    });
    expect(checkWorkspace(root).violations).toEqual([]);
  });

  it('checks dynamic import() and export … from (all three specifier forms)', () => {
    const root = makeRoot();
    addPkg(root, 'commands');
    addPkg(root, 'runtime', {
      files: {
        'src/index.ts':
          "export const p = import('three');\nexport * from '@thirdlight/commands';\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.map((v) => v.line).sort((a, b) => a - b)).toEqual([1, 2]);
    expect(vs.some((v) => v.rule === 'forbidden-external')).toBe(true);
    expect(vs.some((v) => v.rule === 'forbidden-edge')).toBe(true);
  });

  it('flags globalThis assignments', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      files: {
        'src/index.ts':
          'export const a = 1;\nglobalThis.__thirdlight = { a };\nglobalThis["__thirdlight2"] = 2;\nif (globalThis.x === 1) { globalThis.y = 3; }\n',
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(3);
    expect(vs.every((v) => v.rule === 'globalthis-assignment')).toBe(true);
  });

  it('fails a web framework in declared dependencies', () => {
    const root = makeRoot();
    addPkg(root, 'three-adapter', { devDependencies: { express: '4.19.2' } });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('forbidden-framework');
    expect(v[0].file).toBe('packages/three-adapter/package.json');
  });

  it('fails a declared dependency on a not-implemented workspace package', () => {
    const root = makeRoot();
    addPkg(root, 'commands', { dependencies: { '@thirdlight/editor': '0.0.0' } });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('premature-wiring');
  });

  it('flags a stray directory under packages/ without a package.json', () => {
    const root = makeRoot();
    mkdirSync(join(root, 'packages', 'half-done'), { recursive: true });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('stray-packages-dir');
  });

  it('lists the offending file and line (DoD: every violation is file:line)', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      files: { 'src/index.ts': 'export const a = 1;\nimport * as THREE from \'three\';\nexport const c = THREE.Color;\n' },
    });
    const v = checkWorkspace(root).violations[0];
    expect(v.file).toBe('packages/runtime/src/index.ts');
    expect(v.line).toBe(2);
    expect(v.message).toContain("'three'");
  });

  it('covers every unit of the list in the edge table', () => {
    for (const u of UNITS) {
      expect(NODE_SIDE_ALLOWED[u], `edge table row for '${u}'`).toBeDefined();
    }
  });
});

describe('the desktop shell', () => {
  it('imports only electron, its Node built-ins, its own files and the leaf; nothing imports it', () => {
    const root = makeRoot();
    addPkg(root, LEAF_UNIT);
    addPkg(root, 'backend');
    addPkg(root, 'desktop-shell', {
      files: {
        'src/index.ts': "import { app } from 'electron';\nimport { join } from 'node:path';\nimport { readFile } from 'node:fs/promises';\nimport { totalmem } from 'node:os';\nimport { one } from '@thirdlight/shared';\nimport { x } from './own';\nexport const ok = [app, join, readFile, totalmem, one, x];\n",
        'src/own.ts': 'export const x = 1;\n',
      },
    });
    expect(checkWorkspace(root).violations).toEqual([]);
    writeFileSync(
      join(root, 'packages/desktop-shell/src/bad.ts'),
      "import { server } from '@thirdlight/backend';\nimport ws from 'ws';\nimport { createServer } from 'node:http';\nexport const y = [server, ws, createServer];\n",
    );
    writeFileSync(join(root, 'packages/backend/src/uses-shell.ts'), "import { ok } from '@thirdlight/desktop-shell';\nexport const z = ok;\n");
    const rules = checkWorkspace(root).violations.map((v) => v.rule).sort();
    expect(rules).toEqual(['forbidden-edge', 'forbidden-edge', 'forbidden-external', 'node-builtin-forbidden']);
  });
});

describe('the leaf unit', () => {
  it('may be value-imported by every unit and by a bundle entry', () => {
    const root = makeRoot();
    addPkg(root, LEAF_UNIT, { files: { 'src/index.ts': 'export const one = 1;\n' } });
    for (const u of UNITS.filter((name) => name !== LEAF_UNIT && NODE_SIDE_ALLOWED[name].noLeaf !== true)) {
      addPkg(root, u, { files: { 'src/index.ts': `import { one } from '@thirdlight/${LEAF_UNIT}';\nexport const two = one + 1;\n` } });
    }
    // A bundle entry has its own exact edge row; the leaf is allowed there too.
    const entry = join(root, 'packages/exporter/src/export-mesh-worker.ts');
    writeFileSync(entry, `import { one } from '@thirdlight/${LEAF_UNIT}';\nexport const three = one + 2;\n`);
    expect(checkWorkspace(root).violations).toEqual([]);
  });

  it('imports nothing: no workspace package, no third-party package, no Node built-in', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, LEAF_UNIT, {
      files: {
        'src/index.ts': "import { ok } from '@thirdlight/project-model';\nimport * as THREE from 'three';\nimport { join } from 'node:path';\nexport const x = [ok, THREE, join];\n",
      },
    });
    const rules = checkWorkspace(root).violations.map((v) => v.rule).sort();
    expect(rules).toEqual(['forbidden-edge', 'forbidden-external', 'node-builtin-forbidden']);
    expect(NODE_SIDE_ALLOWED[LEAF_UNIT]).toEqual({ packages: [], external: [], node: [] });
  });
});

// --- 04-review repair regressions -------------------------------------------

describe('R2 — extraction of the normative import forms (04-review R2)', () => {
  it('extracts default + namespace import (import React, * as panels from …)', () => {
    const specs = extractSpecifiers(
      "import React, * as panels from '@thirdlight/editor';\n",
    );
    expect(specs).toHaveLength(1);
    expect(specs[0].spec).toBe('@thirdlight/editor');
    expect(specs[0].kind).toBe('import');
    expect(specs[0].line).toBe(1);
    expect(specs[0].typeOnly).toBe(false);
  });

  it('extracts an import with a comment between tokens', () => {
    const specs = extractSpecifiers(
      "import /* note */ { App } from '@thirdlight/editor';\n",
    );
    expect(specs).toHaveLength(1);
    expect(specs[0].spec).toBe('@thirdlight/editor');
    expect(specs[0].line).toBe(1);
  });

  it('extracts a dynamic import with an options argument (the R2 repro form)', () => {
    const specs = extractSpecifiers(
      "const p = import('@thirdlight/editor', {});\n",
    );
    expect(specs).toHaveLength(1);
    expect(specs[0].spec).toBe('@thirdlight/editor');
    expect(specs[0].kind).toBe('dynamic-import');
    expect(specs[0].typeOnly).toBe(false);
  });

  it('extracts a dynamic import with a multi-line options object', () => {
    const specs = extractSpecifiers(
      "const p = import('three', {\n  foo: { bar: 1 },\n});\n",
    );
    expect(specs).toHaveLength(1);
    expect(specs[0].spec).toBe('three');
  });

  it('ignores import-like text in comments and string literals', () => {
    const specs = extractSpecifiers(
      "// import 'commented-out';\n" +
        "/* import { x } from 'commented-out-2'; */\n" +
        "const s = 'import \"prose\" from nowhere';\n" +
        "const t = `import 'tpl-prose'`\n" +
        "import real from 'real';\n",
    );
    expect(specs.map((s) => s.spec)).toEqual(['real']);
  });

  it('classifies type-only vs value import/export forms', () => {
    const cases = [
      ["import type { T } from 's';", true],
      ["import type T from 's';", true],
      ["import type * as ns from 's';", true],
      ["import { type A, type B } from 's';", true],
      ["import { type A } from 's';", true],
      ["import { T } from 's';", false],
      ["import T from 's';", false],
      ["import * as ns from 's';", false],
      ["import T, { A } from 's';", false],
      ["import T, * as ns from 's';", false],
      ["import { type A, b } from 's';", false],
      ["import {} from 's';", false],
      ["import 's';", false],
      ["export type { T } from 's';", true],
      ["export type * from 's';", true],
      ["export { T } from 's';", false],
      ["export * from 's';", false],
      ["const p = import('s');", false],
    ];
    for (const [src, typeOnly] of cases) {
      const specs = extractSpecifiers(src);
      expect(specs, src).toHaveLength(1);
      expect(specs[0].typeOnly, src).toBe(typeOnly);
    }
  });

  it('does not pass a runtime with default+namespace editor imports (the R2 repro)', () => {
    const root = makeRoot();
    addPkg(root, 'editor');
    addPkg(root, 'runtime', {
      files: {
        'src/index.ts':
          "import React, * as panels from '@thirdlight/editor';\nexport const x = [React, panels];\n",
      },
    });
    const r = checkWorkspace(root);
    expect(r.specifiersChecked).toBe(1);
    const v = r.violations.find((v) => v.rule === 'forbidden-edge');
    expect(v).toBeDefined();
    expect(v.file).toBe('packages/runtime/src/index.ts');
    expect(v.line).toBe(1);
  });
});

describe('R3 — types-only edges', () => {
  it('fails editor → commands value imports (the R3 repro)', () => {
    const root = makeRoot();
    addPkg(root, 'commands');
    addPkg(root, 'editor', {
      files: {
        'src/index.ts':
          "import { apply } from '@thirdlight/commands';\napply();\nexport const x = true;\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('types-only-edge');
    expect(vs[0].file).toBe('packages/editor/src/index.ts');
    expect(vs[0].line).toBe(1);
  });

  it('fails editor → project-model value imports; allows import type', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, 'editor', {
      files: {
        'src/bad.ts':
          "import { serializeCanonical } from '@thirdlight/project-model';\nexport const x = serializeCanonical;\n",
        'src/good.ts':
          "import type { Snapshot } from '@thirdlight/project-model';\nexport type S = Snapshot;\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('types-only-edge');
    expect(vs[0].file).toBe('packages/editor/src/bad.ts');
    expect(vs[0].line).toBe(1);
  });

  it('fails backend → project-model value imports; keeps the other backend edges', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, 'protocol');
    addPkg(root, 'workspace');
    addPkg(root, 'exporter');
    addPkg(root, 'backend', {
      files: {
        'src/bad.ts':
          "import { parseProject } from '@thirdlight/project-model';\nexport const x = parseProject;\n",
        'src/good.ts':
          "import type { Snapshot } from '@thirdlight/project-model';\n" +
          "import { validateWsEvent } from '@thirdlight/protocol';\n" +
          "import { openWorkspaceService } from '@thirdlight/workspace';\n" +
          "import { exportProject } from '@thirdlight/exporter';\n" +
          "export const y = [Snapshot, validateWsEvent, openWorkspaceService, exportProject];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('types-only-edge');
    expect(vs[0].file).toBe('packages/backend/src/bad.ts');
  });

  it('allows backend value imports of the project-model png subpath only', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { exports: { '.': './src/index.ts', './png': './src/png.ts', './other': './src/other.ts' }, files: { 'src/index.ts': 'export const a = 1;\n', 'src/png.ts': 'export const p = 1;\n', 'src/other.ts': 'export const o = 1;\n' } });
    addPkg(root, 'backend', {
      files: {
        'src/good.ts': "import { p } from '@thirdlight/project-model/png';\nexport const y = p;\n",
        'src/bad.ts': "import { o } from '@thirdlight/project-model/other';\nexport const x = o;\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('types-only-edge');
    expect(vs[0].file).toBe('packages/backend/src/bad.ts');
  });

  it('restricts exporter → workspace to types; permits model/protocol value imports', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, 'protocol');
    addPkg(root, 'workspace');
    addPkg(root, 'exporter', {
      files: {
        'src/bad.ts':
          "import { serializeCanonical } from '@thirdlight/project-model';\n" +
          "import { encodeWsEvent } from '@thirdlight/protocol';\n" +
          "import { openWorkspaceService } from '@thirdlight/workspace';\n" +
          "export const x = [serializeCanonical, encodeWsEvent, openWorkspaceService];\n",
        'src/good.ts':
          "import type { Project } from '@thirdlight/project-model';\n" +
          "import type { WsEvent } from '@thirdlight/protocol';\n" +
          "import type { WorkspaceService } from '@thirdlight/workspace';\n" +
          "export type R = [Project, WsEvent, WorkspaceService];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('types-only-edge');
    expect(vs[0].line).toBe(3);
    expect(vs[0].message).toContain('exporter → workspace');
  });

  it('fails protocol → project-model/commands value imports (the "(types; pure code, no I/O)" row — recorded interpretation)', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, 'commands');
    addPkg(root, 'protocol', {
      files: {
        'src/bad.ts':
          "import { validateProjectV4 } from '@thirdlight/project-model';\n" +
          "import { apply } from '@thirdlight/commands';\n" +
          "export const x = [validateProjectV4, apply];\n",
        'src/good.ts':
          "import type { Project } from '@thirdlight/project-model';\n" +
          "import type { Envelope } from '@thirdlight/commands';\n" +
          "export type W = [Project, Envelope];\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'types-only-edge')).toBe(true);
    expect(vs.map((v) => v.line).sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it('fails value re-exports and dynamic imports of types-only edges; allows export type', () => {
    const root = makeRoot();
    addPkg(root, 'commands');
    addPkg(root, 'editor', {
      files: {
        'src/reexport.ts': "export { apply } from '@thirdlight/commands';\n",
        'src/dynamic.ts': "const p = import('@thirdlight/commands', {});\nexport const x = p;\n",
        'src/reexport-type.ts': "export type { CommandEnvelope } from '@thirdlight/commands';\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.map((v) => v.file).sort()).toEqual([
      'packages/editor/src/dynamic.ts',
      'packages/editor/src/reexport.ts',
    ]);
    expect(vs.every((v) => v.rule === 'types-only-edge')).toBe(true);
  });

  it('does not restrict value imports on edges without the types-only qualifier', () => {
    const root = makeRoot();
    addPkg(root, 'project-model');
    addPkg(root, 'commands');
    addPkg(root, 'workspace');
    // commands → project-model and workspace → commands are value edges.
    addPkg(root, 'commands', {
      files: {
        'src/index.ts':
          "import { parseProject } from '@thirdlight/project-model';\nexport const p = parseProject;\n",
      },
    });
    addPkg(root, 'workspace', {
      files: {
        'src/index.ts':
          "import { apply } from '@thirdlight/commands';\nexport const a = apply;\n",
      },
    });
    expect(checkWorkspace(root).violations).toEqual([]);
  });
});

describe('R4 — React declaration scope', () => {
  it('fails react/react-dom declared in a non-editor package (the R4 repro)', () => {
    const root = makeRoot();
    addPkg(root, 'three-adapter', {
      dependencies: { react: '19.3.0', 'react-dom': '19.3.0' },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'react-declared-outside-editor')).toBe(true);
    expect(vs[0].file).toBe('packages/three-adapter/package.json');
  });

  it('fails the React type packages declared outside editor', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      devDependencies: { '@types/react': '19.3.0', '@types/react-dom': '19.3.0' },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(2);
    expect(vs.every((v) => v.rule === 'react-declared-outside-editor')).toBe(true);
  });

  it('allows react + type packages declared in editor (dependencies and devDependencies)', () => {
    const root = makeRoot();
    addPkg(root, 'editor', {
      dependencies: { react: '19.3.0', 'react-dom': '19.3.0' },
      devDependencies: {
        '@types/react': '19.3.0',
        '@types/react-dom': '19.3.0',
        '@types/three': '0.186.0',
      },
    });
    expect(checkWorkspace(root).violations).toEqual([]);
  });

  it('fails react declared in the root manifest (R4: declarations, not merely source use)', () => {
    const root = makeRoot();
    const rootPkg = {
      name: 'thirdlight',
      version: '0.0.0',
      private: true,
      devDependencies: { typescript: '5.9.3', react: '19.3.0' },
    };
    writeFileSync(join(root, 'package.json'), JSON.stringify(rootPkg, null, 2));
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('react-declared-outside-editor');
    expect(vs[0].file).toBe('package.json');
  });

  it('fails a web framework declared in the root manifest', () => {
    const root = makeRoot();
    const rootPkg = {
      name: 'thirdlight',
      version: '0.0.0',
      private: true,
      dependencies: { express: '4.19.2' },
    };
    writeFileSync(join(root, 'package.json'), JSON.stringify(rootPkg, null, 2));
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('forbidden-framework');
    expect(vs[0].file).toBe('package.json');
  });
});

describe('R5 — package-local test files (narrow vitest policy)', () => {
  it('allows vitest imports in designated package test files (the R5 repro)', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', {
      files: {
        'src/index.ts': 'export const ok = true;\n',
        'src/index.test.ts':
          "import { test, expect } from 'vitest';\n" +
          "import { ok } from './index';\n" +
          "test('ok', () => { expect(ok).toBe(true); });\n",
      },
    });
    expect(checkWorkspace(root).violations).toEqual([]);
  });

  it('allows vitest subpath imports in .spec.tsx test files', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      files: {
        'src/step.spec.tsx': "import { defineConfig } from 'vitest/config';\nexport const x = defineConfig;\n",
      },
    });
    expect(checkWorkspace(root).violations).toEqual([]);
  });

  it('forbids direct vitest imports in production files', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', {
      files: {
        'src/index.ts': "import { expect } from 'vitest';\nexport const x = expect;\n",
      },
    });
    const v = checkWorkspace(root).violations;
    expect(v).toHaveLength(1);
    expect(v[0].rule).toBe('forbidden-external');
  });

  it('keeps the cross-package edge rules for test files (tests are not exempt)', () => {
    const root = makeRoot();
    addPkg(root, 'commands');
    addPkg(root, 'runtime', {
      files: {
        'src/step.test.ts':
          "import { test } from 'vitest';\n" +
          "import { apply } from '@thirdlight/commands';\n" +
          "test('x', () => { apply(); });\n",
      },
    });
    const vs = checkWorkspace(root).violations;
    expect(vs).toHaveLength(1);
    expect(vs[0].rule).toBe('forbidden-edge');
    expect(vs[0].line).toBe(2);
  });
});

describe('re-review F1/F2 — AST extraction and type-only classification', () => {
  it.each([
    ["// 😀\nimport { App } from '@thirdlight/editor';", 2],
    ["const re = /`/;\nimport { App } from '@thirdlight/editor';", 2],
    ["import{ App }from '@thirdlight/editor';", 1],
    ["export{ App }from '@thirdlight/editor';", 1],
    ["/* 😀 */\r\nimport '@thirdlight/editor';", 2],
    ["import { 面板 } from '@thirdlight/editor';", 1],
    [String.raw`import '@thirdlight/\u0065ditor';`, 1],
    ["const p = import(`@thirdlight/editor`);", 1],
    ["const text = `nested ${import('@thirdlight/editor')}`;", 1],
  ])('rejects forbidden edge through valid syntax: %s', (source, line) => {
    const root = makeRoot();
    addPkg(root, 'editor');
    addPkg(root, 'runtime', { files: { 'src/index.ts': source } });
    expect(extractSpecifiers(source)).toEqual([
      expect.objectContaining({ spec: '@thirdlight/editor', line, typeOnly: false }),
    ]);
    const result = runBoundaryCLI(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`packages/runtime/src/index.ts:${line}: [forbidden-edge]`);
  });

  it('does not invent imports in regex literals, strings, comments or TSX text', () => {
    const src = `const pattern = /import('three')/;
const prose = "import('three')";
// import('three')
const view = <div>import('three'){import('@thirdlight/runtime')}</div>;`;
    expect(extractSpecifiers(src, 'view.tsx')).toEqual([
      { spec: '@thirdlight/runtime', kind: 'dynamic-import', line: 4, typeOnly: false },
    ]);
    expect(extractSpecifiers('const f = <T>(v: T) => v; import "three";', 'generic.ts'))
      .toEqual([expect.objectContaining({ spec: 'three' })]);
  });

  it.each([
    ["import { type as apply } from '@thirdlight/commands'; apply();", false],
    ["import { type } from '@thirdlight/commands';", false],
    ["export { type as apply } from '@thirdlight/commands';", false],
    ["export { type Command, type Result as R } from '@thirdlight/commands';", true],
    ["export { type Command, apply } from '@thirdlight/commands';", false],
    ["export {} from '@thirdlight/commands';", false],
    ["type C = import('@thirdlight/commands').Command;", true],
  ])('classifies and enforces contextual type bindings: %s', (source, typeOnly) => {
    const root = makeRoot();
    addPkg(root, 'commands');
    addPkg(root, 'editor', { files: { 'src/index.ts': source } });
    expect(extractSpecifiers(source)[0].typeOnly).toBe(typeOnly);
    const result = runBoundaryCLI(root);
    expect(result.status).toBe(typeOnly ? 0 : 1);
    if (!typeOnly) expect(result.stderr).toContain('[types-only-edge]');
  });

  it('fails closed for nonliteral dynamic imports rather than bypassing the graph', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', { files: {
      'src/index.ts': "const target = 'three'; import(target); import(`three/${target}`);",
    } });
    const vs = checkWorkspace(root).violations;
    expect(vs.map((v) => v.rule)).toEqual(['unresolved-import-target', 'unresolved-import-target']);
    expect(runBoundaryCLI(root).status).toBe(1);
  });
});

describe('re-review F3 — production cannot acquire the test-only tooling exception', () => {
  it.each([
    "import { helper } from './helper.test'; export { helper };",
    "export { helper } from './helper.test.ts';",
    "export * from './helper.test.js';",
    "const helper = import('./helper.test');",
    "export type { helper } from './helper.test';",
  ])('rejects a resolved production-to-test edge: %s', (source) => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: {
      'src/index.ts': source,
      'src/helper.test.ts': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    const result = runBoundaryCLI(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('packages/project-model/src/index.ts:1: [production-to-test]');
  });

  it('rejects a production barrel that re-exports a test', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: {
      'src/index.ts': "export { helper } from './barrel';",
      'src/barrel.ts': "export * from './helper.spec';",
      'src/helper.spec.tsx': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    expect(checkWorkspace(root).violations).toEqual([
      expect.objectContaining({ file: 'packages/project-model/src/barrel.ts', rule: 'production-to-test' }),
    ]);
  });

  it('resolves directory package entry points to the actual test file', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: {
      'src/index.ts': "export * from './helpers';",
      'src/helpers/package.json': JSON.stringify({ main: './index.test.ts' }),
      'src/helpers/index.test.ts': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    expect(checkWorkspace(root).violations[0]?.rule).toBe('production-to-test');
  });

  it('respects moduleSuffixes instead of assuming the spelling names a production file', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: {
      'tsconfig.json': JSON.stringify({ compilerOptions: {
        moduleResolution: 'bundler', module: 'esnext', moduleSuffixes: ['.test', ''],
      } }),
      'src/index.ts': "export * from './helper';",
      'src/helper.test.ts': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    expect(checkWorkspace(root).violations[0]?.rule).toBe('production-to-test');
  });

  it('does not permit a production-named symlink to hide a test target', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: {
      'src/index.ts': "export * from './alias';",
      'src/helper.test.ts': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    symlinkSync('./helper.test.ts', join(root, 'packages/project-model/src/alias.ts'));
    expect(checkWorkspace(root).violations).toEqual([
      expect.objectContaining({ rule: 'production-to-test', file: 'packages/project-model/src/index.ts' }),
    ]);
  });

  it.each([
    { '.': './src/helper.test.ts' },
    { '.': './src/index.ts', './helper': { types: './src/helper.test.ts', default: './src/index.ts' } },
  ])('rejects public test exports, including self-reference/conditional paths', (exports) => {
    const root = makeRoot();
    addPkg(root, 'project-model', { exports, files: {
      'src/index.ts': 'export const value = 1;',
      'src/helper.test.ts': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    expect(checkWorkspace(root).violations[0]?.rule).toBe('test-public-export');
  });

  it('keeps ordinary internal code and test-to-test imports legal', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: {
      'src/index.ts': "export * from './helper';",
      'src/helper.ts': 'export const value = 1;',
      'src/index.test.ts': "import { value } from './index'; import { helper } from './helper.test';",
      'src/helper.test.ts': "import { expect } from 'vitest'; export const helper = expect;",
    } });
    expect(checkWorkspace(root).violations).toEqual([]);
    expect(runBoundaryCLI(root).status).toBe(0);
  });
});

describe('specifier extraction (the three normative forms)', () => {
  it('extracts import forms with line numbers', () => {
    const src =
      "import a from 'one';\n" +
      "import { b, c } from 'two';\n" +
      "import * as d from 'three';\n" +
      "import e, { f } from 'four';\n" +
      "import 'five';\n" +
      "import type { T } from 'six';\n" +
      "import type g from 'seven';\n" +
      "import {\n  h,\n  i,\n} from 'multi';\n";
    const specs = extractSpecifiers(src);
    expect(specs.map((s) => s.spec)).toEqual([
      'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'multi',
    ]);
    expect(specs[0].line).toBe(1);
    expect(specs[4].line).toBe(5);
    expect(specs[7].line).toBe(8);
  });

  it('extracts export-from and dynamic import() forms', () => {
    const src =
      "export * from 'star';\n" +
      "export { a } from 'named';\n" +
      "export type { T } from 'typed';\n" +
      "const p = import('dyn');\n" +
      "const q = import('dyn2');\n";
    const specs = extractSpecifiers(src);
    expect(specs.map((s) => s.spec)).toEqual(['star', 'named', 'typed', 'dyn', 'dyn2']);
    expect(specs.every((s, i) => s.line === i + 1)).toBe(true);
  });

  it('does not match import.meta, require(), or plain prose', () => {
    const src =
      "const url = import.meta.url;\n" +
      "const r = require('old-style');\n" +
      "const s = 'use import from carefully';\n";
    expect(extractSpecifiers(src)).toEqual([]);
  });
});
describe('check 2 — genre vocabulary in package sources', () => {
  it('fails a package source file with a genre word, tests inside src included, naming file and line', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', {
      files: {
        'src/index.ts': 'export const ok = true;\n',
        'src/count.test.ts': "// neutral line\nconst name = 'Coins';\n",
      },
    });
    const r = checkVocabulary(root, []);
    expect(r.violations).toEqual([
      expect.objectContaining({ file: 'packages/runtime/src/count.test.ts', line: 2, rule: 'genre-vocabulary' }),
    ]);
  });

  it('splits identifiers, so camelCase and snake_case names cannot hide a word', () => {
    expect(vocabularyHits('let bestScore = 0; const enemy_count = 1; type LevelComplete = 1;').map((h) => h.word.toLowerCase()))
      .toEqual(['score', 'enemy', 'level complete']);
  });

  it('matches whole words only (a particle lifetime, a goalpost-free scoreboard are not hits)', () => {
    expect(vocabularyHits('particle lifetime; scoreboard; beaconing; livestock; the item stays on')).toEqual([]);
    expect(vocabularyHits('the Sprout project; a PLATFORMER; stomped').length).toBe(3);
  });

  it('allows a reviewed allowlist row and fails a stale one', () => {
    const root = makeRoot();
    addPkg(root, 'project-model', { files: { 'src/index.ts': "export const OLD = { coin: 'coins' };\n" } });
    const row = { file: 'packages/project-model/src/index.ts', pattern: /^coins?$/i, reason: 'test' };
    const stale = { file: 'packages/project-model/src/other.ts', pattern: /^gem$/i, reason: 'test' };
    writeFileSync(join(root, stale.file), 'export const two = 2;\n');
    expect(checkVocabulary(root, [row]).violations).toEqual([]);
    expect(checkVocabulary(root, [row, stale]).violations).toEqual([
      expect.objectContaining({ file: stale.file, rule: 'genre-vocabulary-stale-allowlist' }),
    ]);
  });

  it('the CLI (npm run build) exits non-zero on a hit', () => {
    const root = makeRoot();
    addPkg(root, 'runtime', { files: { 'src/index.ts': '/** a checkpoint */\nexport const ok = true;\n' } });
    const out = runBoundaryCLI(root);
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain('[genre-vocabulary]');
    expect(out.stderr).toContain('packages/runtime/src/index.ts:1');
  });

  it('the repository passes with a short allowlist', () => {
    const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
    const r = checkVocabulary(repo);
    expect(r.violations).toEqual([]);
    expect(VOCABULARY_ALLOWLIST.length).toBeLessThanOrEqual(5);
    for (const row of VOCABULARY_ALLOWLIST) {
      expect(row.reason.length).toBeGreaterThan(10);
      expect(readFileSync(join(repo, row.file), 'utf8').length).toBeGreaterThan(0);
    }
  });
});
