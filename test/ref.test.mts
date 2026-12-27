// Reading a release: the repository as it was at a tag, whatever is checked out or being edited now.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/generic.mts";
import { answer } from "../web/src/answer.js";
import { npmLock, repo } from "./helpers.mts";

const CLI = fileURLToPath(new URL("../src/cli.mts", import.meta.url));
const run = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 10_000 });
const files = (version: string) => {
  const root = { name: "r", dependencies: { a: version } };
  return {
    "package.json": JSON.stringify(root),
    "package-lock.json": npmLock({ "": root, "node_modules/a": { version } }),
  };
};
const git = (dir: string, ...args: string[]) => {
  const id = [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "tag.gpgsign=false",
  ];
  const r = spawnSync("git", ["-C", dir, ...id, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const write = (dir: string, version: string) => {
  for (const [path, text] of Object.entries(files(version))) writeFileSync(join(dir, path), text);
};
// 1.0.0 at the tag, 2.0.0 in the last commit, 3.0.0 on disk
const released = repo(files("1.0.0"));
git(released, "tag", "-a", "v1", "-m", "v1");
write(released, "2.0.0");
git(released, "commit", "-qam", "later");
write(released, "3.0.0");
const has = (a: ReturnType<typeof analyze>, v: string) => answer(a, `a@${v}`).presence === "present";

describe("--ref", () => {
  it("reads the tag, not the last commit and not the files on disk", () => {
    const before = git(released, "status", "--porcelain", "-b");
    const a = analyze(released, { ref: "v1" });
    assert.ok(has(a, "1.0.0") && !has(a, "2.0.0") && !has(a, "3.0.0"));
    assert.ok(has(analyze(released, { source: "head" }), "2.0.0"));
    assert.ok(has(analyze(released, { source: "worktree" }), "3.0.0"));
    assert.equal(git(released, "status", "--porcelain", "-b"), before);
  });
  it("names the commit behind an annotated tag", () => {
    const a = analyze(released, { ref: "v1" });
    assert.equal(a.commit, git(released, "rev-parse", "v1^{commit}"));
    assert.deepEqual([a.ref, a.source, a.dirty], ["v1", "commit", false]);
    assert.ok(a.commit.startsWith(a.head));
  });
  it("works the same in find and sbom", () => {
    const x = JSON.parse(run(released, "find", "a", "--ref", "v1", "--json").stdout);
    assert.deepEqual([x.ecosystems[0].versions[0].version, x.ref], ["1.0.0", "v1"]);
    assert.match(run(released, "find", "a", "--ref=v1").stdout, /v1/);
    const bom = JSON.parse(run(released, "sbom", "--ref", "v1").stdout);
    assert.ok(bom.components.some((c: { purl?: string }) => c.purl === "pkg:npm/a@1.0.0"));
  });
  it("knows whether the lists on disk differ from the commit", () => {
    assert.equal(analyze(released, { source: "worktree" }).dirty, true);
    const clean = repo(files("1.0.0"));
    assert.equal(analyze(clean, { source: "worktree" }).dirty, false);
    writeFileSync(join(clean, "notes.txt"), "not a list");
    assert.equal(analyze(clean, { source: "worktree" }).dirty, false);
  });
  it("names the repository after its origin, not after the folder", () => {
    const r = repo(files("1.0.0"));
    git(r, "remote", "add", "origin", "https://u:p@example.invalid/team/shop.git");
    assert.equal(analyze(r, { source: "worktree" }).repo, "shop");
    git(r, "remote", "set-url", "origin", "git@example.invalid:shop2.git");
    assert.equal(analyze(r, { source: "worktree" }).repo, "shop2");
  });
});

describe("a command that isaribi does not understand", () => {
  for (const args of [
    ["sbom", "--reff", "v1"],
    ["sbom", "--ref"],
    ["sbom", "--ref", ""],
    ["sbom", "--ref", "no-such-tag"],
    ["sbom", "--ref=--all"],
    ["sbom", "--ref", "v1", "--head"],
    ["sbom", "-o"],
    ["sbom", "-o", ""],
    ["sbom", "extra"],
    ["sbom", "--json"],
    ["find", "a", "b"],
    ["find", "a", "-o", "x.json"],
    ["serch", "a"],
    ["--port", "abc"],
  ])
    it(`exits 2 and writes nothing: ${args.join(" ")}`, () => {
      const r = run(released, ...args, ...(args.includes("-o") || args[0] !== "sbom" ? [] : ["-o", "out.json"]));
      assert.equal(r.status, 2, r.stdout.slice(0, 200));
      assert.equal(r.stdout, "");
      assert.ok(r.stderr.trim() && !/\n\s+at /.test(r.stderr), r.stderr);
      assert.ok(!existsSync(join(released, "out.json")));
    });
  it("prints how to use it", () => {
    const r = run(released, "--help");
    assert.equal(r.status, 0);
    for (const word of ["find", "sbom", "--ref", "--fail-on-prod", "-o"]) assert.ok(r.stdout.includes(word), word);
  });
});
