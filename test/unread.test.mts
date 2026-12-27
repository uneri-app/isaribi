// "Not in this repository" may only be said about files that were read to the end.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { analyze as analyzeSupported } from "../src/generic.mts";
import { answer } from "../web/src/answer.js";
import { analyzeEvery as analyze, npmLock, repo } from "./helpers.mts";

const ask = (files: Record<string, string>, q: string) => answer(analyze(repo(files), { source: "worktree" }), q);

// The file, and the text of the entry for the package that is asked about
const lockfiles: Record<string, { file: string; before: string; entry: string; after?: string; name?: string }> = {
  "package-lock.json": {
    file: "package-lock.json",
    before: '{"lockfileVersion":3,"packages":{',
    entry: '"node_modules/zed":{"version":"1.0.0"}',
    after: "}}",
  },
  "pnpm 9": {
    file: "pnpm-lock.yaml",
    before: "lockfileVersion: '9.0'\n\npackages:\n\n  a@1.0.0:\n    resolution: {integrity: sha512-a}\n\n  ",
    entry: "zed@1.0.0:\n    resolution: {integrity: sha512-z}\n",
  },
  "pnpm 5": {
    file: "pnpm-lock.yaml",
    before: "lockfileVersion: 5.4\n\npackages:\n\n  /a/1.0.0:\n    dev: false\n\n  ",
    entry: "/zed/1.0.0:\n    resolution: {integrity: sha512-z}\n    dev: false\n",
  },
  "yarn 1": {
    file: "yarn.lock",
    before: '# yarn lockfile v1\n\n\na@^1.0.0:\n  version "1.0.0"\n\n',
    entry: 'zed@^1.0.0:\n  version "1.0.0"\n',
  },
  "yarn 4": {
    file: "yarn.lock",
    before: "__metadata:\n  version: 8\n\n",
    entry: '"zed@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "zed@npm:1.0.0"\n',
  },
  "Cargo.lock": {
    file: "Cargo.lock",
    before: 'version = 4\n\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n\n',
    entry: '[[package]]\nname = "zed"\nversion = "1.0.0"\nsource = "registry+x"\n',
  },
  "uv.lock": {
    file: "uv.lock",
    before: "version = 1\n\n",
    entry: '[[package]]\nname = "zed"\nversion = "1.0.0"\nsource = { registry = "x" }\n',
  },
  "poetry.lock": {
    file: "poetry.lock",
    before: '[[package]]\nname = "a"\nversion = "1.0.0"\n\n',
    entry: '[[package]]\nname = "zed"\nversion = "1.0.0"\n',
  },
  "gradle.lockfile": {
    file: "gradle.lockfile",
    before: "# comment\ng:a:1.0.0=runtimeClasspath\n",
    entry: "g:zed:1.0.0=runtimeClasspath\nempty=\n",
  },
  "go.mod": {
    file: "go.mod",
    before: "module example.invalid/m\n\ngo 1.22\n\nrequire (\n\t",
    entry: "example.invalid/zed v1.0.0\n",
    after: ")\n",
    name: "example.invalid/zed",
  },
};

describe("a file that is cut off", () => {
  for (const [label, { file, before, entry, after = "", name = "zed" }] of Object.entries(lockfiles)) {
    it(`finds the package in the whole file (${label})`, () =>
      assert.equal(ask({ [file]: before + entry + after }, name).presence, "present"));

    it(`never answers "absent" for the entry it was cut in (${label})`, () => {
      // One repository per kind; only the file changes
      const dir = repo({ [file]: before });
      const wrong: string[] = [];
      for (let i = 1; i < entry.length; i++) {
        writeFileSync(join(dir, file), before + entry.slice(0, i));
        if (answer(analyze(dir, { source: "worktree" }), name).presence === "absent") wrong.push(entry.slice(0, i));
      }
      assert.deepEqual(wrong, []);
    });
  }
});

describe("lines and files that cannot be read", () => {
  const pip = "# via r\nflask==1.0 --hash=sha256:aa\n"; // a complete list, but for the line under test
  for (const line of [
    "git+https://github.invalid/o/foo.git@v1",
    "https://files.invalid/foo-1.0.tar.gz",
    "./wheels/foo-1.0-py3-none-any.whl",
    "-r https://files.invalid/base.txt",
    "-r base.txt",
    "-e git+https://github.invalid/o/foo.git",
    "???",
  ])
    it(`reports a requirements line it cannot name (${line})`, () => {
      const x = ask({ "requirements.txt": `${pip}${line}\n` }, "foo");
      assert.equal(x.presence, "unknown");
      assert.ok(x.unread.some((u) => u.path === "requirements.txt" && u.why === "partly-read"));
      assert.equal(ask({ "requirements.txt": `${line}\n` }, "foo").presence, "unknown");
    });
  for (const line of ["-i https://pypi.invalid/simple", "-c limits.txt", "-e .", "-r requirements-more.txt", "# note"])
    it(`does not doubt a requirements file because of ${line}`, () => {
      const files = { "requirements.txt": `${pip}${line}\n`, "requirements-more.txt": pip };
      assert.equal(ask(files, "foo").presence, "absent");
    });
  it("takes the name that a git requirement gives", () => {
    const x = ask({ "requirements.txt": "git+https://github.invalid/o/foo.git@v1#egg=foo\n" }, "foo");
    assert.deepEqual([x.presence, x.ecosystems[0]?.eco], ["present", "PyPI"]);
  });

  for (const [file, text] of [
    ["requirements.txt", "flask==1.0\n"],
    ["package.json", '{"dependencies":{"flask":"1.0.0"}}'],
    ["go.mod", "module example.invalid/m\n"],
  ])
    it(`reports a UTF-16 ${file}`, () => {
      const dir = repo({}, { commit: false });
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), Buffer.from(`\ufeff${text}`, "utf16le"));
      const x = answer(analyze(dir, { source: "worktree" }), "flask");
      assert.deepEqual([x.presence, x.unread[0]?.why], ["unknown", "broken"]);
    });

  it("asks about requirements that the lockfile next to them, or above them, does not cover", () => {
    const uv = {
      "pyproject.toml": '[project]\nname = "p"\ndependencies = ["zed"]\n',
      "uv.lock":
        'version = 1\n[[package]]\nname = "p"\nversion = "1"\nsource = { virtual = "." }\ndependencies = [{ name = "zed" }]\n[[package]]\nname = "zed"\nversion = "1.0"\nsource = { registry = "x" }\n',
    };
    assert.equal(ask({ ...uv, "services/legacy/requirements.txt": "flask==1.0\n" }, "jinja2").presence, "unknown");
    assert.equal(ask({ ...uv, "requirements.txt": "flask==1.0\n" }, "jinja2").presence, "unknown");
    assert.equal(ask({ ...uv, "requirements.txt": "zed==1.0\n" }, "jinja2").presence, "absent");
  });

  it("names first what keeps the answer open, then what lies outside the product", () => {
    const files = {
      "examples/x/bun.lock": "x\n",
      "packages/z/package.json": '{"name":"z","dependencies":{"b":"^1.0.0"}}',
    };
    assert.deepEqual(
      ask(files, "zzz").unread.map((u) => u.path),
      ["packages/z/package.json", "examples/x/bun.lock"],
    );
  });

  it("uses only the .gitmodules that git uses", () => {
    const text = '[submodule "g"]\n\tpath = googletest\n\turl = x\n';
    const lock = npmLock({ "node_modules/a": { version: "1.0.0" } });
    assert.equal(ask({ "package-lock.json": lock, "third_party/x/.gitmodules": text }, "zzz").presence, "absent");
    assert.equal(ask({ "package-lock.json": lock, ".gitmodules": text }, "zzz").presence, "unknown");
  });
});

it("names what is nearest to the root first: a screen shows only the first few", () => {
  const files = {
    "apps/a/android/build.gradle": "",
    "apps/pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "examples/yarn.lock": "",
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  };
  const { unread } = answer(analyzeSupported(repo(files), { source: "worktree" }), "zed");
  assert.deepEqual(
    unread.map((u) => u.path),
    ["pnpm-lock.yaml", "apps/pnpm-lock.yaml", "apps/a/android/build.gradle", "examples/yarn.lock"],
  );
});
