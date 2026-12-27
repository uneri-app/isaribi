// Shapes of real lockfiles and manifests that once produced a wrong answer.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inDir } from "../src/unread.mts";
import { toCycloneDX } from "../src/sbom-export.mts";
import { sbomModel } from "../src/sbom-model.mts";
import { type Answer, answer, stronger, toHits } from "../web/src/answer.js";
import { analyzeEvery as analyze, npmLock, repo } from "./helpers.mts";

type Files = Record<string, string>;
const ask = (files: Files, q: string) => answer(analyze(repo(files), { source: "worktree" }), q);
// "npm 1.0.0 prod: b@1.0.0 > a@1.0.0", one line per version, with its first path
const brief = (x: Answer) =>
  x.ecosystems.flatMap((e) =>
    e.versions.map((v) => `${e.eco} ${v.version ?? v.spec} ${v.scope}: ${v.paths[0]?.path.join(" > ") ?? "-"}`),
  );
const pkg = (extra: object) => JSON.stringify({ name: "r", ...extra });
const crlf = (files: Files) =>
  Object.fromEntries(Object.entries(files).map(([p, t]) => [p, t.replaceAll("\n", "\r\n")]));

describe("versions with build metadata", () => {
  const cargo = {
    "Cargo.toml": '[package]\nname = "c"\n[dependencies]\nwasi = "0.11"\n',
    "Cargo.lock":
      'version = 4\n[[package]]\nname = "c"\nversion = "0.1.0"\ndependencies = ["wasi"]\n[[package]]\nname = "wasi"\nversion = "0.11.0+snapshot"\nsource = "registry+x"\n',
  };
  it("matches without the metadata", () => assert.equal(ask(cargo, "wasi@0.11.0").presence, "present"));
  it("does not match other metadata", () => assert.equal(ask(cargo, "wasi@0.11.0+other").presence, "absent"));
});

describe("Yarn", () => {
  it("reads a berry key that is too long for one line", () => {
    const files = {
      "package.json": pkg({ dependencies: { foo: "^1.0.0" } }),
      "yarn.lock":
        '__metadata:\n  version: 8\n\n? "foo@npm:^1.0.0, foo@npm:^1.0.1"\n:\n  version: 1.0.99\n  resolution: "foo@npm:1.0.99"\n\n"r@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "r@workspace:."\n  dependencies:\n    foo: "npm:^1.0.0"\n',
    };
    assert.deepEqual(brief(ask(files, "foo")), ["npm 1.0.99 prod: foo@1.0.99"]);
  });

  const v1 = {
    "package.json": pkg({ private: true, workspaces: ["packages/*"] }),
    "packages/a/package.json": JSON.stringify({ name: "a", dependencies: { foo: "^1.0.0" } }),
    "yarn.lock":
      '# yarn lockfile v1\n\n\nfoo@^1.0.0:\n  version "1.0.1"\n  dependencies:\n    bar "^2.0.0"\n\nbar@^2.0.0:\n  version "2.0.0"\n',
  };
  it("knows that the lockfile of a v1 workspace covers its members", () => {
    const x = ask(v1, "zzz");
    assert.deepEqual([x.presence, x.unread], ["absent", []]);
  });
  it("reads a v1 lockfile with CRLF", () =>
    assert.deepEqual(brief(ask(crlf(v1), "bar")), ["npm 2.0.0 prod: foo@1.0.1 > bar@2.0.0"]));
  it("does not take a package outside the workspaces for a member", () => {
    const files = { ...v1, "tools/package.json": JSON.stringify({ name: "t", dependencies: { q: "^1.0.0" } }) };
    assert.equal(ask(files, "q@1.0.0").presence, "unknown");
  });
});

describe("pnpm", () => {
  const v5 = {
    "package.json": pkg({ dependencies: { g: "github:o/g", h: "1.0.0" }, devDependencies: { al: "npm:real@1.0.0" } }),
    "pnpm-lock.yaml":
      "lockfileVersion: 5.4\ndependencies:\n  g: github.com/o/g/abc123\n  h: npm.corp.example/h/1.0.0\ndevDependencies:\n  al: /real/1.0.0\npackages:\n  /real/1.0.0:\n    dev: true\n  npm.corp.example/h/1.0.0:\n    dev: false\n  github.com/o/g/abc123:\n    name: g\n    version: 3.0.0\n    dev: false\n",
  };
  const v6 = {
    "package.json": v5["package.json"],
    "pnpm-lock.yaml":
      "lockfileVersion: '6.0'\ndependencies:\n  g:\n    specifier: github:o/g\n    version: github.com/o/g/abc123\n  h:\n    specifier: 1.0.0\n    version: 1.0.0\ndevDependencies:\n  al:\n    specifier: npm:real@1.0.0\n    version: /real@1.0.0\npackages:\n  /real@1.0.0:\n    dev: true\n  /h@1.0.0(p@1.0.0):\n    dev: false\n  github.com/o/g/abc123:\n    name: g\n    version: 3.0.0\n    dev: false\n",
  };
  const v9 = {
    "package.json": pkg({ dependencies: { g: "github:o/g", t: "file:t.tgz" } }),
    "pnpm-lock.yaml":
      "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      g:\n        specifier: github:o/g\n        version: https://codeload.example/o/g/tar.gz/abc\n      t:\n        specifier: file:t.tgz\n        version: file:t.tgz\npackages:\n  g@https://codeload.example/o/g/tar.gz/abc:\n    resolution: {tarball: x}\n    version: 3.0.0\n  t@file:t.tgz:\n    resolution: {tarball: file:t.tgz}\n    version: 2.0.0\nsnapshots:\n  g@https://codeload.example/o/g/tar.gz/abc: {}\n  t@file:t.tgz: {}\n",
  };
  for (const [label, files] of Object.entries({ v5, v6 }))
    it(`reads git, registry-host and alias entries (${label})`, () => {
      assert.deepEqual(brief(ask(files, "g")), ["npm 3.0.0 prod: g@3.0.0"]);
      assert.deepEqual(brief(ask(files, "h")), ["npm 1.0.0 prod: h@1.0.0"]);
      assert.deepEqual(brief(ask(files, "real")), ["npm 1.0.0 dev: real@1.0.0"]);
    });
  it("takes the version of git and tarball entries from their body (v9)", () => {
    assert.deepEqual(brief(ask(v9, "g@3.0.0")), ["npm 3.0.0 prod: g@3.0.0"]);
    assert.deepEqual(brief(ask(v9, "t")), ["npm 2.0.0 prod: t@2.0.0"]);
  });
});

describe("code kept in the repository", () => {
  const vendored = {
    "Cargo.toml": '[package]\nname = "app"\n[dependencies]\nossl = { path = "vendor/ossl" }\n',
    "vendor/ossl/Cargo.toml": '[package]\nname = "ossl"\n[dependencies]\nftypes = "1"\n',
    "Cargo.lock":
      'version = 4\n[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = ["ossl"]\n[[package]]\nname = "ftypes"\nversion = "1.0.0"\nsource = "registry+x"\n[[package]]\nname = "ossl"\nversion = "0.10.5"\ndependencies = ["ftypes"]\n',
  };
  it("counts a vendored crate, and what it brings, as production", () => {
    assert.deepEqual(brief(ask(vendored, "ftypes")), ["crates.io 1.0.0 prod: ossl@0.10.5 > ftypes@1.0.0"]);
    assert.deepEqual(brief(ask(vendored, "ossl")), ["crates.io 0.10.5 prod: ossl@0.10.5"]);
  });

  const npmVendor = {
    "package.json": pkg({ dependencies: { foo: "file:vendor/foo" } }),
    "vendor/foo/package.json": JSON.stringify({ name: "foo", version: "1.0.0", dependencies: { dep: "1.0.0" } }),
    "package-lock.json": npmLock({
      "": { name: "r", dependencies: { foo: "file:vendor/foo" } },
      "vendor/foo": { version: "1.0.0", dependencies: { dep: "1.0.0" } },
      "node_modules/foo": { resolved: "vendor/foo", link: true },
      "node_modules/dep": { version: "1.0.0" },
    }),
  };
  it("does the same for a linked npm directory", () => {
    assert.deepEqual(brief(ask(npmVendor, "dep")), ["npm 1.0.0 prod: foo@1.0.0 > dep@1.0.0"]);
    assert.deepEqual(brief(ask(npmVendor, "foo")), ["npm 1.0.0 prod: foo@1.0.0"]);
  });
  it("does the same for a pnpm link", () => {
    const files = {
      ...npmVendor,
      "pnpm-lock.yaml":
        "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      foo:\n        specifier: file:vendor/foo\n        version: link:vendor/foo\n  vendor/foo:\n    dependencies:\n      dep:\n        specifier: 1.0.0\n        version: 1.0.0\npackages:\n  dep@1.0.0:\n    resolution: {integrity: x}\nsnapshots:\n  dep@1.0.0: {}\n",
    } as Files;
    delete files["package-lock.json"];
    assert.equal(ask(files, "dep").ecosystems[0]?.scope, "prod");
    assert.equal(ask(files, "foo").presence, "present");
  });

  it("recognizes a package of this repository", () => {
    assert.equal(ask(vendored, "app").presence, "own");
    assert.equal(ask(vendored, "zzz").presence, "absent");
  });
});

describe("Python", () => {
  const py = (deps = "") => `[project]\nname = "p"\n${deps}`;
  it("reads requirements.txt next to a pyproject.toml", () => {
    const files = { "pyproject.toml": py('dynamic = ["dependencies"]\n'), "requirements.txt": "flask==1.0\n" };
    assert.equal(ask(files, "flask@1.0").presence, "present");
  });
  it("reads the files of a requirements directory", () => {
    const files = { "requirements/base.txt": "django==4.0\n", "requirements/test.txt": "pytest==8.0\n" };
    assert.equal(ask(files, "django").presence, "present");
    assert.equal(ask(files, "pytest").presence, "present");
  });
  it("reads every requirements file of a directory", () => {
    const files = { "requirements-dev.txt": "black==24.0\n", "requirements.txt": "flask==1.0\n" };
    assert.equal(ask(files, "flask").presence, "present");
    assert.equal(ask(files, "black").presence, "present");
  });
  it("reads the output of pip-compile, which lists everything", () => {
    const files = { "requirements.txt": "flask==1.0 \\\n    --hash=sha256:aa \\\n    --hash=sha256:bb\n    # via r\n" };
    assert.equal(ask(files, "flask@1.0").presence, "present");
    assert.equal(ask(files, "zzz").presence, "absent");
  });
  it("does not take hand-written pins for the whole list", () =>
    assert.equal(ask({ "requirements.txt": "flask==1.0\n" }, "zzz").presence, "unknown"));
  it("reports setup.cfg only when it declares dependencies", () => {
    const x = ask({ "setup.cfg": "[options]\ninstall_requires =\n    flask\n" }, "flask");
    assert.deepEqual([x.presence, x.unread[0]?.path], ["unknown", "setup.cfg"]);
    assert.equal(ask({ "setup.cfg": "[flake8]\nmax-line-length = 100\n" }, "flask").presence, "absent");
  });
  it("reports setup.py when pyproject.toml leaves the dependencies to it", () => {
    const x = ask({ "pyproject.toml": py('dynamic = ["dependencies"]\n'), "setup.py": "" }, "flask");
    assert.equal(x.presence, "unknown");
  });

  const uv = {
    "pyproject.toml": '[dependency-groups]\ndev = ["ruff"]\n[tool.uv.workspace]\nmembers = ["app"]\n',
    "app/pyproject.toml": '[project]\nname = "app"\ndependencies = ["uvicorn[standard]", "flask"]\n',
    "examples/flask/requirements.txt": "flask\n",
    "uv.lock":
      'version = 1\n[manifest]\nmembers = ["app"]\n[manifest.dependency-groups]\ndev = [{ name = "ruff" }]\n[[package]]\nname = "app"\nversion = "0.1.0"\nsource = { editable = "app" }\ndependencies = [{ name = "uvicorn", extra = ["standard"] }, { name = "flask" }]\n[[package]]\nname = "uvicorn"\nversion = "1.0"\nsource = { registry = "x" }\n[package.optional-dependencies]\nstandard = [{ name = "uvloop" }]\n[[package]]\nname = "uvloop"\nversion = "0.2"\nsource = { registry = "x" }\n[[package]]\nname = "flask"\nversion = "3.0"\nsource = { registry = "x" }\ndependencies = [{ name = "jinja2" }]\n[[package]]\nname = "jinja2"\nversion = "3.1"\nsource = { registry = "x" }\n[[package]]\nname = "ruff"\nversion = "0.5"\nsource = { registry = "x" }\n',
  };
  it("follows extras, and is not confused by a directory named after a package (uv)", () => {
    assert.deepEqual(brief(ask(uv, "uvloop")), ["PyPI 0.2 prod: uvicorn@1.0 > uvloop@0.2"]);
    assert.deepEqual(brief(ask(uv, "jinja2")), ["PyPI 3.1 prod: flask@3.0 > jinja2@3.1"]);
  });
  it("reads the groups of a workspace root without a project (uv)", () => {
    assert.deepEqual(brief(ask(uv, "ruff")), ["PyPI 0.5 dev: ruff@0.5"]);
    assert.equal(ask(uv, "zzz").presence, "absent");
  });
});

describe("Go replace", () => {
  const files = {
    "go.mod": `module example.invalid/m
go 1.22
require (
	example.invalid/x v1.2.0
	example.invalid/old v1.0.0
	example.invalid/loc v1.0.0
	example.invalid/inc v2.0.0+incompatible
)
replace example.invalid/x v1.0.0 => example.invalid/x v1.1.0
replace example.invalid/old => example.invalid/fork v1.5.0
replace example.invalid/loc => ./loc
`,
  };
  it("applies a versioned replace to that version only", () =>
    assert.equal(ask(files, "example.invalid/x@v1.2.0").presence, "present"));
  it("finds a replaced module by both names", () => {
    assert.equal(ask(files, "example.invalid/old").presence, "present");
    assert.equal(ask(files, "example.invalid/fork@1.5.0").presence, "present");
    assert.equal(ask(files, "example.invalid/loc").presence, "present");
  });
  it("matches +incompatible and partial versions without the v", () => {
    assert.equal(ask(files, "example.invalid/inc@v2.0.0").presence, "present");
    assert.equal(ask(files, "example.invalid/x@1.2").error, "partial-version");
  });
});

describe("files that look read but are not", () => {
  it("reads a gradle.lockfile with CRLF", () => {
    const files = crlf({
      "build.gradle": "dependencies { }\n",
      "gradle.lockfile": "# comment\ng:z:1.0.0=runtimeClasspath\nempty=\n",
    });
    assert.equal(ask(files, "g:z@1.0.0").presence, "present");
  });
  for (const [file, text] of [
    ["yarn.lock", "hello\n"],
    ["pnpm-lock.yaml", "hello\n"],
    ["package-lock.json", "{}"],
    ["Cargo.lock", "\n"],
  ])
    it(`does not trust a ${file} without its format's marker`, () => {
      const x = ask({ [file]: text }, "zzz");
      assert.deepEqual([x.presence, x.unread[0]?.why], ["unknown", "broken"]);
    });
  for (const file of [
    "environment.yml",
    "pylock.toml",
    "Podfile.lock",
    "packages.config",
    "build.sbt",
    "conanfile.txt",
  ])
    it(`reports ${file}`, () => assert.equal(ask({ [file]: "x\n" }, "numpy").unread[0]?.why, "unsupported"));
});

describe("partial versions and commands", () => {
  it("does not call a partial version absent when it is outside the product", () => {
    const files = { "examples/x/package-lock.json": npmLock({ "node_modules/a": { version: "1.0.0" } }) };
    const x = ask(files, "a@1");
    assert.deepEqual([x.error, x.otherVersions.map((o) => o.version)], ["partial-version", ["1.0.0"]]);
  });
  it("does not suggest a command that would change every version", () => {
    const files = {
      "Cargo.toml": '[package]\nname = "c"\n[dependencies]\na = "1"\n',
      "Cargo.lock": 'version = 4\n[[package]]\nname = "c"\nversion = "0.1.0"\n',
    };
    assert.equal(ask(files, "a").unread[0]?.run, "cargo update --workspace");
    const poetry = (v: string) => ({
      "pyproject.toml": '[tool.poetry]\nname = "p"\n[tool.poetry.dependencies]\na = "^1"\n',
      "poetry.lock": `# This file is automatically @generated by Poetry ${v} and should not be changed by hand.\npackage = []\n`,
    });
    assert.equal(ask(poetry("1.8.3"), "a").unread[0]?.run, "poetry lock --no-update");
    assert.equal(ask(poetry("2.0.0"), "a").unread[0]?.run, "poetry lock");
  });
  it("refuses a directory with any control character", () => assert.equal(inDir("a\u009b2J", "npm ls"), null));
});

describe("names and versions", () => {
  it("does not take a manifest without a name for the package its directory is named after", () => {
    const npm = { "services/redis/package.json": '{"dependencies":{"redis":"^4.0.0"}}' };
    const py = { "tools/ruff/pyproject.toml": '[dependency-groups]\ndev = ["ruff"]\n' };
    for (const [files, name] of [[npm, "redis"] as const, [py, "ruff"] as const]) {
      assert.equal(ask(files, name).presence, "present");
      assert.equal(ask(files, "zzz").presence, "unknown");
    }
  });
  const pinned = (v: string) => ({ "requirements.txt": `# via r\ndjango==${v} --hash=sha256:aa\n` });
  it("answers for a two-part version where those are real releases", () => {
    const x = ask(pinned("4.2.1"), "django@4.2");
    assert.deepEqual([x.error, x.presence, x.otherVersions.map((o) => o.version)], [null, "absent", ["4.2.1"]]);
    const jar = { "build.gradle": "x\n", "gradle.lockfile": "g:c:2.6.1=runtimeClasspath\n" };
    assert.equal(ask(jar, "g:c@2.6").presence, "absent");
  });
  it("still asks for more than a major version", () =>
    assert.equal(ask(pinned("4.2.1"), "django@4").error, "partial-version"));
  it("takes 4.2 and 4.2.0 for the same PyPI version", () => {
    assert.equal(ask(pinned("4.2"), "django@4.2.0").presence, "present");
    assert.equal(ask(pinned("4.2.0"), "django@4.2").presence, "present");
  });
  it("calls a peer that is also a dev dependency dev-only with an npm 6 lockfile", () => {
    const files = {
      "package.json": pkg({ devDependencies: { react: "1.0.0" }, peerDependencies: { react: "1.0.0" } }),
      "package-lock.json": '{"lockfileVersion":1,"dependencies":{"react":{"version":"1.0.0","dev":true}}}',
    };
    assert.equal(ask(files, "react").ecosystems[0]?.scope, "dev");
  });
});

describe("packages of the repository that a lockfile lists as a local directory", () => {
  const shared = {
    "packages/shared/package.json": '{"name":"shared","version":"1.0.0","dependencies":{"dep":"1.0.0"}}',
  };
  const app = { "apps/web/package.json": '{"name":"web","dependencies":{"shared":"file:../../packages/shared"}}' };
  const spec = "file:../../packages/shared";
  const samples: Record<string, Files> = {
    npm: {
      ...shared,
      ...app,
      "apps/web/package-lock.json": npmLock({
        "": { name: "web", dependencies: { shared: spec } },
        "../../packages/shared": { version: "1.0.0", dependencies: { dep: "1.0.0" } },
        "../../packages/shared/node_modules/dep": { version: "1.0.0" },
        "node_modules/shared": { resolved: "../../packages/shared", link: true },
      }),
    },
    "yarn 1": {
      ...shared,
      ...app,
      "apps/web/yarn.lock": `# yarn lockfile v1\n\n\ndep@1.0.0:\n  version "1.0.0"\n\n"shared@${spec}":\n  version "1.0.0"\n  dependencies:\n    dep "1.0.0"\n`,
    },
    "yarn 4": {
      ...shared,
      ...app,
      "apps/web/yarn.lock": `__metadata:\n  version: 8\n\n"dep@npm:1.0.0":\n  version: 1.0.0\n  resolution: "dep@npm:1.0.0"\n\n"shared@${spec}::locator=web%40workspace%3A.":\n  version: 1.0.0\n  resolution: "shared@${spec}#../../packages/shared::hash=1&locator=web%40workspace%3A."\n  dependencies:\n    dep: "npm:1.0.0"\n\n"web@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "web@workspace:."\n  dependencies:\n    shared: "${spec}"\n`,
    },
    "pnpm 6": {
      ...shared,
      "package.json": pkg({ dependencies: { shared: "file:packages/shared" } }),
      "pnpm-lock.yaml":
        "lockfileVersion: '6.0'\ndependencies:\n  shared:\n    specifier: file:packages/shared\n    version: file:packages/shared\npackages:\n  /dep@1.0.0:\n    dev: false\n  file:packages/shared:\n    resolution: {directory: packages/shared, type: directory}\n    name: shared\n    version: 1.0.0\n    dependencies:\n      dep: 1.0.0\n    dev: false\n",
    },
    poetry: {
      "shared/pyproject.toml": '[tool.poetry]\nname = "shared"\n[tool.poetry.dependencies]\ndep = "1.0.0"\n',
      "app/pyproject.toml":
        '[tool.poetry]\nname = "app"\n[tool.poetry.dependencies]\nshared = { path = "../shared" }\n',
      "app/poetry.lock":
        '[[package]]\nname = "dep"\nversion = "1.0.0"\n\n[[package]]\nname = "shared"\nversion = "1.0.0"\n[package.dependencies]\ndep = "1.0.0"\n[package.source]\ntype = "directory"\nurl = "../shared"\n',
    },
  };
  for (const [label, files] of Object.entries(samples))
    it(`knows them as its own, and keeps what they bring (${label})`, () => {
      const a = analyze(repo(files), { source: "worktree" });
      assert.equal(answer(a, "shared").presence, "own");
      assert.equal(answer(a, "dep@1.0.0").ecosystems[0]?.scope, "prod");
      const external = toCycloneDX(sbomModel(a), { name: "t", version: "0" }).components.filter(
        (c) => "purl" in c && c.purl,
      );
      assert.deepEqual([...new Set(external.map((c) => c.name))], ["dep"]);
    });
  it("still lists a tarball (yarn 1)", () => {
    const files = {
      "package.json": pkg({ dependencies: { t: "file:t.tgz" } }),
      "yarn.lock": '# yarn lockfile v1\n\n\n"t@file:t.tgz":\n  version "2.0.0"\n',
    };
    assert.deepEqual(brief(ask(files, "t")), ["npm 2.0.0 prod: t@2.0.0"]);
  });
});

describe("what the SBOM and the screens are given", () => {
  it("writes no component for a Gradle declaration without coordinates or a version", () => {
    const files = {
      "build.gradle.kts": 'dependencies {\n  implementation(libs.bundles.web)\n  implementation("g:c:1.+")\n}\n',
    };
    const a = analyze(repo(files), { source: "worktree" });
    const purls = toCycloneDX(sbomModel(a), { name: "t", version: "0" }).components.flatMap((c) =>
      c.purl ? [c.purl] : [],
    );
    assert.deepEqual(purls, []);
  });
  it("draws a hit on the right one of two packages with the same directory and name", () => {
    const files = {
      "package.json": JSON.stringify({ name: "n", dependencies: { a: "1.0.0" } }),
      "package-lock.json": npmLock({
        "": { name: "n", dependencies: { a: "1.0.0" } },
        "node_modules/a": { version: "1.0.0" },
      }),
      "pyproject.toml": '[project]\nname = "n"\ndependencies = ["b"]\n',
    };
    const a = analyze(repo(files), { source: "worktree" });
    assert.deepEqual(
      toHits(answer(a, "a"), a).map((h) => [h.pkg.id, h.locked]),
      [["npm:n", true]],
    );
  });
  it("keeps the stronger scope when two hits share a line of the graph", () => {
    assert.equal(stronger("prod", "dev"), "prod");
    assert.equal(stronger(false, "dev"), "dev");
  });
});
