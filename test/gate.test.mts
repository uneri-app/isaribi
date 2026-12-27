// The exit codes for CI. What could not be confirmed must never end like "not in this repository".
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { render } from "../src/answer-text.mts";
import { gate } from "../src/gate.mts";
import { analyze } from "../src/generic.mts";
import { answer } from "../web/src/answer.js";
import { npmLock, repo } from "./helpers.mts";

type Files = Record<string, string>;
const CLI = fileURLToPath(new URL("../src/cli.mts", import.meta.url));
const read = (files: Files) => analyze(repo(files), { source: "worktree" });
const npm = (root: object, dir = ""): Files => ({
  [`${dir}package.json`]: JSON.stringify({ name: "r", ...root }),
  [`${dir}package-lock.json`]: npmLock({ "": { name: "r", ...root }, "node_modules/a": { version: "1.0.0" } }),
});
const prod = npm({ dependencies: { a: "1.0.0" } });
const dev = npm({ devDependencies: { a: "1.0.0" } });
const noLock = (root: object) => ({ "package.json": JSON.stringify({ name: "r", ...root }) });
const pnpm = { "web/pnpm-lock.yaml": "lockfileVersion: '9.0'\npackages:\n  z@1.0.0: {}\n" };
const pom = {
  "pom.xml":
    "<project><groupId>x</groupId><artifactId>m</artifactId><version>1</version><dependencies><dependency><groupId>g</groupId><artifactId>z</artifactId><version>1.0</version></dependency></dependencies></project>",
};
const crate = {
  "Cargo.toml": '[package]\nname = "c"\n[dependencies]\na = "1"\n',
  "Cargo.lock":
    'version = 4\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n[[package]]\nname = "c"\nversion = "0.1.0"\ndependencies = ["a"]\n',
};

describe("gate", () => {
  // files, question, --fail-on-prod, --fail-on-any
  const cases: [string, Files, string, number, number][] = [
    ["in production", prod, "a@1.0.0", 1, 1],
    ["not that version", prod, "a@9.9.9", 0, 0],
    ["not there", prod, "zzz", 0, 0],
    ["for development only", dev, "a", 0, 1],
    ["not known for what", noLock({ dependencies: { w: "1" }, devDependencies: { a: "1.0.0" } }), "a", 3, 1],
    ["declared, but the version is not known", noLock({ dependencies: { a: "^1.0.0" } }), "a@1.0.5", 3, 3],
    ["nothing to read", { "Gemfile.lock": "x" }, "a", 3, 3],
    ["in examples only", npm({ dependencies: { a: "1.0.0" } }, "examples/x/"), "a", 0, 1],
    ["in examples, with an unread list", { ...npm({}, "examples/x/"), ...pnpm }, "a", 3, 1],
    ["for development, with an unread list", { ...dev, ...pnpm }, "a", 3, 1],
    ["in production, with an unread list", { ...prod, ...pnpm }, "a", 1, 1],
    ["not there, with an unread list in examples", { ...prod, "examples/x/Gemfile.lock": "x" }, "zzz", 0, 3],
    ["a package of the repository itself", prod, "r", 0, 0],
  ];
  for (const [label, files, q, onProd, onAny] of cases)
    it(label, () => {
      const x = answer(read(files), q);
      assert.deepEqual([gate(x, "prod"), gate(x, "any")], [onProd, onAny]);
    });
});

describe("a question about one ecosystem", () => {
  const both = read({ ...dev, "rs/Cargo.toml": crate["Cargo.toml"], "rs/Cargo.lock": crate["Cargo.lock"] });

  it("answers for that ecosystem only", () => {
    const ecos = (q: string) => answer(both, q).ecosystems.map((e) => e.eco);
    assert.deepEqual(ecos("a"), ["crates.io", "npm"]);
    assert.deepEqual(ecos("npm:a@1.0.0"), ["npm"]);
    assert.deepEqual(ecos("cargo:a"), ["crates.io"]);
    assert.deepEqual(ecos("pkg:npm/a@1.0.0"), ["npm"]);
    assert.equal(answer(read(crate), "npm:a").presence, "absent");
    assert.equal(answer(read(pom), "maven:g:z@1.0").presence, "present");
  });
  it("does not offer versions, places or packages of the others", () => {
    assert.deepEqual(answer(read(crate), "npm:a@2.0.0").otherVersions, []);
    assert.equal(answer(read(crate), "npm:a@1").error, null);
    assert.equal(answer(read(crate), "npm:c").presence, "absent");
    assert.deepEqual(answer(read(npm({}, "examples/x/")), "cargo:a").outside, []);
  });
  it("is not held back by a list of another ecosystem", () => {
    const x = read({ ...prod, ...pom, "Gemfile.lock": "x" });
    assert.equal(answer(x, "zzz").presence, "unknown");
    const only = answer(x, "npm:zzz");
    assert.deepEqual([only.presence, only.unread, gate(only, "prod")], ["absent", [], 0]);
  });
  it("is held back by its own lists, and by what may hold anything", () => {
    assert.equal(answer(read({ ...prod, ...pnpm }), "npm:zzz").presence, "unknown");
    assert.equal(answer(read({ ...prod, "build.sbt": "x" }), "maven:g:zzz").presence, "unknown");
    const sub = { ...prod, ".gitmodules": '[submodule "s"]\n\tpath = s\n\turl = x\n' };
    assert.equal(answer(read(sub), "npm:zzz").presence, "unknown");
  });
});

describe("isaribi find in CI", () => {
  const find = (files: Files, ...args: string[]) =>
    spawnSync(process.execPath, [CLI, "find", ...args], { cwd: repo(files), encoding: "utf8" });

  it("says why it stops, apart from the answer", () => {
    const found = find(prod, "a", "--fail-on-prod", "--json");
    assert.equal(found.status, 1);
    assert.match(found.stderr, /--fail-on-prod: /);
    assert.equal(JSON.parse(found.stdout).presence, "present");
    const unsure = find({ "Gemfile.lock": "x" }, "a", "--fail-on-any");
    assert.equal(unsure.status, 3);
    assert.match(unsure.stderr, /--fail-on-any: could not confirm/);
  });
  it("ends with 0 when nothing was asked of it", () => {
    for (const files of [prod, { "Gemfile.lock": "x" }] as Files[]) {
      const r = find(files, "a");
      assert.deepEqual([r.status, r.stderr], [0, ""]);
    }
  });
  it("takes one of the two options", () => assert.equal(find(prod, "a", "--fail-on-prod", "--fail-on-any").status, 2));
  it("explains the exit codes", () => {
    const { stdout } = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
    for (const code of ["0 ", "1 ", "2 ", "3 "]) assert.match(stdout.split("Exit codes")[1], new RegExp(`\\b${code}`));
    assert.match(stdout, /--fail-on-any/);
  });
});

it("says in words what the exit code says: not only for development when a list was not read", () => {
  const root = { name: "r", devDependencies: { a: "1.0.0" } };
  const files = {
    "package.json": JSON.stringify(root),
    "package-lock.json": npmLock({ "": root, "node_modules/a": { version: "1.0.0", dev: true } }),
    "Gemfile.lock": "",
  };
  const x = answer(analyze(repo(files), { source: "worktree" }), "a");
  assert.equal(gate(x, "prod"), 3);
  assert.match(render(x), /^a: in this repository, used for development and tests; could not confirm for production\n/);
  assert.doesNotMatch(render(x), /only/);
});
