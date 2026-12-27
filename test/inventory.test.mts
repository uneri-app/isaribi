import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inventory } from "../src/inventory.mts";
import { analyze } from "../src/generic.mts";
import { repo } from "./helpers.mts";

const list = (kind: string, text: string) => inventory(kind, text).map((x) => `${x.name}@${x.version}`);

describe("inventory", () => {
  it("reads every document of a pnpm lockfile, whichever section each one uses", () => {
    const text =
      "lockfileVersion: '9.0'\npackages:\n  pnpm@12.0.0:\n    resolution: {integrity: x}\n---\nlockfileVersion: '9.0'\nsnapshots:\n  '@s/a@1.0.0(b@2.0.0)': {}\n";

    assert.deepEqual(list("pnpm-lock.yaml", text), ["pnpm@12.0.0", "@s/a@1.0.0"]);
  });

  it("reads a pnpm document written as JSON", () =>
    assert.deepEqual(list("pnpm-lock.yaml", '---\nlockfileVersion: x\n---\n{ "packages": { "a@1.0.0": {} } }\n'), [
      "a@1.0.0",
    ]));

  it("reads a pnpm key that is too long for one line", () =>
    assert.deepEqual(list("pnpm-lock.yaml", "packages:\n\n  ? a@1.0.0(b@2.0.0)\n  : resolution: {integrity: x}\n"), [
      "a@1.0.0",
    ]));

  it("reads the slash-separated keys of old pnpm lockfiles", () =>
    assert.deepEqual(list("pnpm-lock.yaml", "packages:\n  /@s/a/1.0.0_react@17.0.2:\n    dev: true\n"), [
      "@s/a@1.0.0",
    ]));

  it("does not list the workspaces of a berry lockfile", () => {
    const text =
      '__metadata:\n  version: 8\n\n"ui@*, ui@workspace:packages/ui":\n  version: 0.0.0-use.local\n  resolution: "ui@workspace:packages/ui"\n\n"a@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "a@npm:1.0.0"\n';

    assert.deepEqual(list("yarn.lock", text), ["a@1.0.0"]);
  });
});

it("reads nothing but manifests and lockfiles", () => {
  const files = { "package.json": '{"name":"shop","dependencies":{"a":"1.0.0"}}' };
  const notes = { ".kiro/specs/s/spec.json": '{"traces_uc":"UC-1"}', ".kiro/specs/s/design.md": "shop\n" };
  const pkgs = (f: Record<string, string>) =>
    analyze(repo(f), { source: "worktree" }).pkgs.map((p) => ({ ...p, files: 0 }));
  assert.deepEqual(pkgs({ ...files, ...notes }), pkgs(files));
});
