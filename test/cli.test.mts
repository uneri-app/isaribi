// The command line as a user runs it: a child process in the repository.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/generic.mts";
import { render } from "../src/answer-text.mts";
import { answer } from "../web/src/answer.js";
import { npmLock, repo } from "./helpers.mts";

const CLI = fileURLToPath(new URL("../src/cli.mts", import.meta.url));
const find = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [CLI, "find", ...args], { cwd, encoding: "utf8" });
const npm = (root: object, packages: Record<string, object>) => ({
  "package.json": JSON.stringify({ name: "r", ...root }),
  "package-lock.json": npmLock({ "": { name: "r", ...root }, ...packages }),
});
const r = repo(
  npm(
    { dependencies: { a: "1.0.0", b: "1.0.0" } },
    {
      "node_modules/a": { version: "1.0.0" },
      "node_modules/b": { version: "1.0.0", dependencies: { a: "2.0.0" } },
      "node_modules/b/node_modules/a": { version: "2.0.0" },
    },
  ),
);
const devOnly = repo(npm({ devDependencies: { a: "1.0.0" } }, { "node_modules/a": { version: "1.0.0" } }));
const say = (files: Record<string, string>, q: string) =>
  render(answer(analyze(repo(files), { source: "worktree" }), q));

// In CI a missing build must fail these tests, not skip them
const notBuilt =
  !process.env.CI && !existsSync(new URL("../web/dist/index.html", import.meta.url)) && "run npm run build first";

describe("the local server", () => {
  it("survives an address that cannot be decoded", { skip: notBuilt }, async () => {
    const p = spawn(process.execPath, [CLI, "--no-open"], { cwd: r });
    try {
      const url = await new Promise<string>((ok, fail) => {
        p.on("exit", (code) => fail(new Error(`it stopped with ${code}`)));
        p.stdout.on(
          "data",
          (d) => String(d).match(/http:\/\/[\d.:]+/) && ok(String(d).match(/http:\/\/[\d.:]+/)?.[0] ?? ""),
        );
      });
      assert.equal((await fetch(`${url}/%zz`)).status, 400);
      assert.equal((await fetch(`${url}/generic/index.json`)).status, 200);
      const [cdx, spdx] = await Promise.all(
        ["cdx", "spdx"].map(async (f) => (await fetch(`${url}/sbom.${f}.json`)).json()),
      );
      assert.deepEqual([cdx.specVersion, spdx.spdxVersion], ["1.7", "SPDX-2.3"]);
    } finally {
      p.kill();
    }
  });

  // Containers and WSL often have none
  it("keeps running when there is no program that opens a browser", {
    skip: process.platform === "win32" || notBuilt,
  }, async () => {
    const bin = mkdtempSync(join(tmpdir(), "isaribi-bin-"));
    const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    symlinkSync(git, join(bin, "git"));
    const p = spawn(process.execPath, [CLI], { cwd: r, env: { ...process.env, PATH: bin } });
    try {
      const url = await new Promise<string>((ok, fail) => {
        p.on("exit", (code) => fail(new Error(`it stopped with ${code}`)));
        p.stdout.on("data", (d) => ok(String(d).match(/http:\/\/[\d.:]+/)?.[0] ?? ""));
      });
      await new Promise((ok) => setTimeout(ok, 300));
      assert.equal((await fetch(url)).status, 200);
    } finally {
      p.kill();
      rmSync(bin, { recursive: true });
    }
  });
});

describe("isaribi find", () => {
  it("prints the scope, the version and the path", () =>
    assert.match(find(r, "a@2.0.0").stdout, /production[\s\S]*2\.0\.0[\s\S]*b@1\.0\.0 → a@2\.0\.0/));

  it("prints the versions that are there instead", () =>
    assert.match(
      find(r, "a@9.9.9").stdout,
      /not in this repository[\s\S]*1\.0\.0[\s\S]*2\.0\.0|not in this repository[\s\S]*2\.0\.0[\s\S]*1\.0\.0/,
    ));

  it("gives the same answer as JSON", () => {
    const { repo: _r, commit: _c, ref: _f, source, ...x } = JSON.parse(find(r, "a", "--json").stdout);

    assert.equal(source, "worktree");
    assert.deepEqual(x, JSON.parse(JSON.stringify(answer(analyze(r, { source: "worktree" }), "a"))));
  });

  for (const q of ["a@^1.0.0", "a@1", ""])
    it(`exits 2 for ${JSON.stringify(q)}`, () => {
      const { status, stderr } = find(r, q);

      assert.equal(status, 2);
      assert.match(stderr, /exact version|full version|Usage/);
    });

  it("fails on the asked version only", () => {
    assert.equal(find(r, "a@2.0.0", "--fail-on-prod").status, 1);
    assert.equal(find(r, "a@9.9.9", "--fail-on-prod").status, 0);
    assert.equal(find(devOnly, "a", "--fail-on-prod").status, 0);
  });

  it("does not let an unknown scope pass --fail-on-prod", () => {
    // No lockfile: w may bring a into production
    const files = { "package.json": '{"name":"r","dependencies":{"w":"1.0.0"},"devDependencies":{"a":"1.0.0"}}' };

    assert.equal(find(repo(files), "a", "--fail-on-prod").status, 3);
  });

  it("never calls a dev-only package safe", () => {
    const { stdout } = find(devOnly, "a");

    assert.match(stdout, /only for development and tests/);
    assert.doesNotMatch(stdout, /safe|not affected|no impact/i);
  });
});

describe("isaribi sbom", () => {
  it("says what is not in it", () => {
    const dir = repo({
      "package.json": '{"name":"r","dependencies":{"a":"^1.0.0"}}',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    });
    const r = spawnSync(process.execPath, [CLI, "sbom"], { cwd: dir, encoding: "utf8" });
    assert.match(r.stderr, /not complete[\s\S]*pnpm-lock\.yaml/);
    assert.equal(JSON.parse(r.stdout).bomFormat, "CycloneDX");
  });
});

describe("the text of an answer", () => {
  it("shows what is outside the product, with its place", () =>
    assert.match(
      say({ ...npm({}, {}), "examples/x/package-lock.json": npmLock({ "node_modules/a": { version: "1.0.0" } }) }, "a"),
      /^a: in this repository, outside the product[\s\S]*1\.0\.0 .*examples\/x\/package-lock\.json/,
    ));

  it("shows the command to run when there is no list, and that isaribi did not run it", () => {
    const text = say({ "package.json": JSON.stringify({ name: "r", dependencies: { a: "^1.0.0" } }) }, "zzz");

    assert.match(text, /^zzz: could not confirm/);
    assert.match(text, /package\.json: no lockfile[\s\S]*npm install --package-lock-only/);
    assert.match(text, /isaribi does not run/);
  });

  it("says when only the version is unknown", () =>
    assert.match(
      say({ "package.json": JSON.stringify({ name: "r", dependencies: { a: "^1.0.0" } }) }, "a@1.0.5"),
      /declared, but the exact version could not be confirmed[\s\S]*\^1\.0\.0/,
    ));

  it("notes that a crate in Cargo.lock may not be built", () =>
    assert.match(
      say(
        {
          "Cargo.toml": '[package]\nname = "c"\n[dependencies]\na = "1"\n',
          "Cargo.lock":
            'version = 4\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n[[package]]\nname = "c"\nversion = "0.1.0"\ndependencies = ["a"]\n',
        },
        "a",
      ),
      /may not be built/,
    ));

  it("does not pass control characters from the repository to the terminal", () => {
    const text = say({ "package.json": JSON.stringify({ name: "\u001b[2Jr", dependencies: { a: "1.0.0" } }) }, "a");

    assert.ok(!text.includes("\u001b"));
  });
});
