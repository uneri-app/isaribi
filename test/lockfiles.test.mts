// Reading yarn.lock and pnpm-lock.yaml: cases that once went wrong.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Lock, type Raw, pnpmLock, yarnLock } from "../src/generic.mts";

const newLock = (): Lock => ({ ext: new Map(), direct: new Map() });
const list = (m: Map<string, Set<string>>, k: string) => [...(m.get(k) ?? [])].sort();
const npmRaw = (name: string, dir: string, deps: [string, string][]): Raw => ({
  name,
  eco: "npm",
  dir,
  manifest: `${dir}/package.json`,
  deps: deps.map(([n, spec]) => ({ name: n, spec, kind: "prod" as const })),
});

describe("yarn.lock", () => {
  it("keeps the name of a scoped package in berry", () => {
    const raw = npmRaw("app", "app", [["@babel/core", "^7.0.0"]]);
    const L = newLock();

    yarnLock(
      '__metadata:\n  version: 8\n\n"@babel/core@npm:^7.0.0":\n  version: 7.24.0\n',
      [raw],
      new Map([[raw, "npm:app"]]),
      L,
      "app",
    );

    assert.deepEqual(list(L.direct, "npm:app"), ["@babel/core@7.24.0"]);
  });

  it("links dependencies that berry writes with the npm: protocol", () => {
    const raw = npmRaw("app", "app", [["debug", "^4.0.0"]]);
    const L = newLock();
    const text =
      '__metadata:\n  version: 8\n\n"debug@npm:^4.0.0":\n  version: 4.4.1\n  dependencies:\n    ms: "npm:2.1.2"\n\n"ms@npm:2.1.2":\n  version: 2.1.2\n';

    yarnLock(text, [raw], new Map([[raw, "npm:app"]]), L, "app");

    assert.deepEqual(list(L.ext, "debug@4.4.1"), ["ms@2.1.2"]);
  });

  it("resolves only the packages under its own directory", () => {
    const under = npmRaw("y", "yarn/app", [["ms", "^2.1.3"]]);
    const elsewhere = npmRaw("web", "web", [["ms", "^2.1.3"]]);
    const L = newLock();

    yarnLock(
      '# yarn lockfile v1\n\nms@^2.1.3:\n  version "2.1.3"\n',
      [under, elsewhere],
      new Map([
        [under, "npm:y"],
        [elsewhere, "npm:web"],
      ]),
      L,
      "yarn",
    );

    assert.deepEqual(list(L.direct, "npm:y"), ["ms@2.1.3"]);
    assert.equal(L.direct.has("npm:web"), false);
  });
});

describe("pnpm-lock.yaml", () => {
  const dirs = new Map([["pnpm", "npm:p"]]);

  it("keeps a scoped package whose name starts with a digit (v9)", () => {
    const text =
      "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@types/3d-force-graph':\n        specifier: 1.0.0\n        version: 1.0.0\nsnapshots:\n  '@types/3d-force-graph@1.0.0':\n    dependencies:\n      ms: 2.1.3\n";
    const L = newLock();

    pnpmLock(text, dirs, "pnpm", L);

    assert.deepEqual(list(L.ext, "@types/3d-force-graph@1.0.0"), ["ms@2.1.3"]);
  });

  it("keeps a scoped package whose name starts with a digit when lockfileVersion is missing", () => {
    const text =
      "importers:\n  .:\n    dependencies:\n      '@types/3d-force-graph':\n        specifier: 1.0.0\n        version: 1.0.0\nsnapshots:\n  '@types/3d-force-graph@1.0.0':\n    dependencies:\n      ms: 2.1.3\n";
    const L = newLock();

    pnpmLock(text, dirs, "pnpm", L);

    assert.deepEqual(list(L.ext, "@types/3d-force-graph@1.0.0"), ["ms@2.1.3"]);
  });

  it("still reads slash-separated keys (v5)", () => {
    const text =
      "lockfileVersion: 5.4\nimporters:\n  .:\n    dependencies:\n      debug: 4.4.1\npackages:\n  /debug/4.4.1:\n    dependencies:\n      ms: 2.1.3\n";
    const L = newLock();

    pnpmLock(text, dirs, "pnpm", L);

    assert.deepEqual(list(L.ext, "debug@4.4.1"), ["ms@2.1.3"]);
  });
});
