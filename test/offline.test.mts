// isaribi talks to nobody. A clone that lacks files must not make Git fetch them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyze } from "../src/generic.mts";
import { answer } from "../web/src/answer.js";
import { npmLock, repo } from "./helpers.mts";

const CLI = fileURLToPath(new URL("../src/cli.mts", import.meta.url));
const made: string[] = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const partial = (filter: string, more: Record<string, string> = {}) => {
  const from = repo({
    "package.json": '{"name":"r","dependencies":{"a":"1.0.0"}}',
    "it's here/package-lock.json": npmLock({ "node_modules/a": { version: "1.0.0" } }),
    ...more,
  });
  git(from, "config", "uploadpack.allowFilter", "true");
  git(from, "config", "uploadpack.allowAnySHA1InWant", "true");
  const dir = mkdtempSync(join(tmpdir(), "isaribi-partial-"));
  made.push(dir);
  git(dir, "clone", "-q", "--no-checkout", `--filter=${filter}`, pathToFileURL(from).href, "c");
  return join(dir, "c");
};
const objects = (dir: string) => git(dir, "count-objects", "-v").replace(/size.*\n?/g, "");

describe("a clone without all the files", () => {
  it("is not completed: what is missing could not be confirmed", () => {
    const dir = partial("blob:none");
    const before = objects(dir);
    const x = answer(analyze(dir, { source: "head" }), "a");
    assert.equal(objects(dir), before);
    assert.equal(x.presence, "unknown");
    assert.deepEqual(
      x.unread.map((u) => [u.path, u.why]),
      [
        ["package.json", "not-in-clone"],
        ["it's here/package-lock.json", "not-in-clone"],
      ],
    );
  });
  it("shows a command that gets what is missing", { skip: process.platform === "win32" }, () => {
    const dir = partial("blob:none");
    for (const { run } of analyze(dir, { source: "head" }).unread) {
      const r = spawnSync("sh", ["-c", run ?? "false"], { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    }
    assert.equal(answer(analyze(dir, { source: "head" }), "a").presence, "present");
  });
  it("does not hide unread submodules from a question about one ecosystem", () => {
    const root = { name: "r", dependencies: { a: "1.0.0" } };
    const lock = npmLock({ "": root, "node_modules/a": { version: "1.0.0" } });
    const dir = partial("blob:none", { "package-lock.json": lock, ".gitmodules": '[submodule "x"]\n\tpath = x\n' });
    for (const f of ["package.json", "package-lock.json", "it's here/package-lock.json"]) git(dir, "show", `HEAD:${f}`);
    const x = answer(analyze(dir, { source: "head" }), "npm:zzz");
    assert.deepEqual([x.presence, x.unread.map((u) => u.path)], ["unknown", [".gitmodules"]]);
  });
  // Before 2.45, Git does not know GIT_NO_LAZY_FETCH, and stops at the first file it cannot fetch
  it("still reads the other files with an older Git", { skip: process.platform === "win32" }, () => {
    const dir = partial("blob:none", { ".gitmodules": "x" });
    git(dir, "show", "HEAD:it's here/package-lock.json");
    const bin = mkdtempSync(join(tmpdir(), "isaribi-git-"));
    made.push(bin);
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nunset GIT_NO_LAZY_FETCH\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const before = objects(dir);
    const r = spawnSync(process.execPath, [CLI, "find", "a", "--head", "--json"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(objects(dir), before);
    const x = JSON.parse(r.stdout);
    assert.deepEqual(
      [x.presence, x.unread.map((u: { path: string }) => u.path)],
      ["present", [".gitmodules", "package.json"]],
    );
  });
  it("answers from the files on disk when Git cannot compare them with the commit", () => {
    const dir = partial("tree:0");
    git(dir, "checkout", "-q", "HEAD");
    const from = fileURLToPath(git(dir, "config", "remote.origin.url"));
    git(
      from,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    );
    writeFileSync(join(from, "new.txt"), "x");
    git(from, "add", "-A");
    git(
      from,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "y",
    );
    git(dir, "fetch", "-q");
    git(dir, "reset", "-q", "--soft", "FETCH_HEAD");
    const a = analyze(dir, { source: "worktree" });
    assert.deepEqual([answer(a, "a").presence, a.dirty], ["present", true]);
  });
  it("ends with an error when even the list of files is missing", () => {
    const dir = partial("tree:0");
    const before = objects(dir);
    const r = spawnSync(process.execPath, [CLI, "find", "a", "--head"], { cwd: dir, encoding: "utf8" });
    assert.equal(objects(dir), before);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, /this clone does not have/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  });
});
