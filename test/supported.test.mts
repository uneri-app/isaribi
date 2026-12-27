// npm, Cargo and Maven are supported. The other formats isaribi can read are not checked well enough yet:
// it says that it did not read them, as for any format it does not know.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/generic.mts";
import { render } from "../src/answer-text.mts";
import { toCycloneDX } from "../src/sbom-export.mts";
import { sbomModel } from "../src/sbom-model.mts";
import { answer } from "../web/src/answer.js";
import { summarize } from "../web/src/summary.js";
import { npmLock, repo } from "./helpers.mts";

type Files = Record<string, string>;
const read = (files: Files) => analyze(repo(files), { source: "worktree" });
const npm = {
  "package.json": '{"name":"r","dependencies":{"a":"1.0.0"}}',
  "package-lock.json": npmLock({
    "": { name: "r", dependencies: { a: "1.0.0" } },
    "node_modules/a": { version: "1.0.0" },
  }),
};
const pom = (artifact: string) =>
  `<project><groupId>x</groupId><artifactId>m</artifactId><version>1</version><dependencies><dependency><groupId>g</groupId><artifactId>${artifact}</artifactId><version>1.0</version></dependency></dependencies></project>`;

describe("the supported package managers", () => {
  it("answers for npm", () => assert.equal(answer(read(npm), "a").presence, "present"));
  it("answers for Cargo", () => {
    const lock =
      'version = 4\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n[[package]]\nname = "r"\nversion = "0.1.0"\ndependencies = ["a"]\n';
    const a = read({ "Cargo.toml": '[package]\nname = "r"\n[dependencies]\na = "1"\n', "Cargo.lock": lock });
    assert.equal(answer(a, "a").presence, "present");
    assert.equal(answer(a, "zzz").presence, "absent");
  });
  it("answers for Maven", () => assert.equal(answer(read({ "pom.xml": pom("z") }), "g:z").presence, "present"));
});

describe("the other package managers", () => {
  const cases: [string, string, string, string | null][] = [
    ["pnpm", "pnpm-lock.yaml", "lockfileVersion: '9.0'\npackages:\n  zzz@1.0.0: {}\n", "pnpm list -r --depth Infinity"],
    ["Yarn 1", "yarn.lock", '# yarn lockfile v1\n\nzzz@^1:\n  version "1.0.0"\n', "yarn list"],
    [
      "Yarn 4",
      "yarn.lock",
      '__metadata:\n  version: 8\n\n"zzz@npm:1":\n  version: 1.0.0\n',
      "yarn info --all --recursive --name-only",
    ],
    ["uv", "uv.lock", 'version = 1\n[[package]]\nname = "zzz"\nversion = "1"\n', "uv tree"],
    ["Poetry", "poetry.lock", '[[package]]\nname = "zzz"\nversion = "1"\n', "poetry show"],
    ["a Python project", "pyproject.toml", '[project]\nname = "p"\ndependencies = ["zzz==1"]\n', "pip list"],
    ["pip", "requirements.txt", "zzz==1\n", "pip list"],
    ["Go", "go.mod", "module m\ngo 1.22\nrequire example.com/zzz v1.0.0\n", "go list -m all"],
    ["Gradle", "build.gradle", 'dependencies { implementation("g:zzz:1") }\n', "gradle dependencies"],
    ["Gradle in Kotlin", "build.gradle.kts", 'dependencies { implementation("g:zzz:1") }\n', "gradle dependencies"],
    ["Gradle, locked", "gradle.lockfile", "g:zzz:1=runtimeClasspath\nempty=\n", "gradle dependencies"],
  ];
  for (const [label, file, text, run] of cases)
    it(`says that it did not read ${label}`, () => {
      const a = read({ ...npm, [`x/${file}`]: text });
      const x = answer(a, "zzz");
      assert.equal(x.presence, "unknown");
      assert.deepEqual(x.unread, [
        { path: `x/${file}`, why: "unsupported", run: run && `cd x && ${run}`, outside: false },
      ]);
      // What is supported is still answered, and nothing of the rest is in the SBOM
      assert.equal(answer(a, "a").presence, "present");
      assert.ok(!JSON.stringify(toCycloneDX(sbomModel(a), { name: "t", version: "0" }).components).includes("zzz"));
    });

  it("still reads what package.json declares, but not for the whole list", () => {
    const a = read({ "package.json": npm["package.json"], "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
    assert.equal(answer(a, "a").presence, "present");
    assert.equal(answer(a, "zzz").presence, "unknown");
    assert.deepEqual(
      a.unread.map((u) => u.path),
      ["pnpm-lock.yaml"],
    );
  });
  it("does not mind a pyproject.toml that only configures tools", () =>
    assert.equal(
      answer(read({ ...npm, "pyproject.toml": "[tool.ruff]\nline-length = 100\n" }), "zzz").presence,
      "absent",
    ));
  it("does not mind a requirements.txt without requirements", () =>
    assert.equal(answer(read({ ...npm, "requirements.txt": "# none\n" }), "zzz").presence, "absent"));
  it("reads a project of both Maven and Gradle as Maven", () => {
    const a = read({ "pom.xml": pom("z"), "build.gradle": "" });
    assert.deepEqual(
      a.unread.map((u) => u.path),
      ["pom.xml"],
    );
  });
  it("keeps examples apart", () => {
    const x = answer(read({ ...npm, "examples/x/go.mod": "module m\nrequire x.y/z v1.0.0\n" }), "zzz");
    assert.equal(x.presence, "absent");
    assert.equal(x.unread[0].outside, true);
  });
  it("does not call a dependency development-only next to a list it did not read", () => {
    const files = {
      "package.json": '{"name":"r","dependencies":{"w":"1.0.0"},"devDependencies":{"a":"1.0.0"}}',
      "yarn.lock": "# yarn lockfile v1\n",
    };
    assert.equal(answer(read(files), "a").ecosystems[0].scope, "unknown");
  });
});

describe("next to a list isaribi did not read", () => {
  const scoped = (files: Files, q: string) => answer(read(files), q).ecosystems[0].scope;
  const json = (o: object) => JSON.stringify({ name: "r", ...o });
  const testPom = pom("z").replace("<version>1.0</version>", "<version>1.0</version><scope>test</scope>");
  const w = (more = {}) => ({ "node_modules/w": { version: "1.0.0", ...more } });

  it("does not call a Maven package development-only when a Gradle module may ship it", () => {
    assert.equal(scoped({ "lib/pom.xml": testPom }, "g:z"), "dev");
    const gradle = 'dependencies { implementation("g:z:1.0") }';
    assert.equal(scoped({ "lib/pom.xml": testPom, "app/build.gradle": gradle }, "g:z"), "unknown");
    assert.equal(scoped({ "lib/pom.xml": testPom, "examples/x/build.gradle": gradle }, "g:z"), "dev");
  });
  it("does not trust package-lock.json alone for the scope when there is a second lockfile", () => {
    const root = { dependencies: { w: "^1.0.0" }, devDependencies: { a: "1.0.0" } };
    const files = {
      "package.json": json(root),
      "package-lock.json": npmLock({ "": root, ...w(), "node_modules/a": { version: "1.0.0", dev: true } }),
    };
    assert.equal(scoped(files, "a"), "dev");
    assert.equal(scoped({ ...files, "yarn.lock": "# yarn lockfile v1\n" }, "a"), "unknown");
  });
  it("reports a Gradle build next to a pom.xml that is not a project", () => {
    const x = answer(read({ ...npm, "pom.xml": "<project></project>", "build.gradle": "" }), "g:z");
    assert.equal(x.presence, "unknown");
    assert.deepEqual(
      x.unread.map((u) => u.path),
      ["build.gradle"],
    );
  });

  for (const [label, files] of Object.entries<Files>({
    "a go.mod without requirements": { "tools/go.mod": "module m\ngo 1.22\n" },
    "a pyproject.toml without dependencies": { "pyproject.toml": '[project]\nname = "p"\nversion = "1"\n' },
    "a uv.lock that lists only the project": {
      "uv.lock": 'version = 1\n[[package]]\nname = "p"\nversion = "1"\nsource = { virtual = "." }\n',
    },
  }))
    it(`does not mind ${label}`, () => assert.equal(answer(read({ ...npm, ...files }), "zzz").presence, "absent"));
  for (const [label, text] of Object.entries({
    dynamic: '[project]\nname = "p"\ndynamic = ["dependencies"]\n',
    PDM: '[project]\nname = "p"\n[tool.pdm.dev-dependencies]\ntest = ["zzz"]\n',
    Hatch: '[project]\nname = "p"\n[tool.hatch.envs.default]\ndependencies = [\n  "zzz",\n]\n',
  }))
    it(`reports a pyproject.toml with dependencies it cannot tell (${label})`, () =>
      assert.equal(answer(read({ ...npm, "pyproject.toml": text }), "zzz").presence, "unknown"));

  it("does not take a declared version for the installed one", () => {
    const files = {
      "package.json": json({ dependencies: { a: "1.0.0" }, pnpm: { overrides: { a: "2.0.0" } } }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    };
    const x = answer(read(files), "a@1.0.0");
    assert.equal(x.presence, "unknown");
    assert.deepEqual([x.ecosystems[0].versions[0].version, x.ecosystems[0].versions[0].spec], [null, "1.0.0"]);
  });
  it("does not take a declared version for the installed one when it is overridden", () => {
    for (const more of [
      { pnpm: { overrides: { "x>a@1": "2.0.0" } } },
      { resolutions: { "**/a": "2.0.0" } },
      { overrides: { a: "2.0.0" } },
    ]) {
      const x = answer(
        read({ "package.json": json({ dependencies: { a: "1.0.0", b: "1.0.0" }, ...more }) }),
        "a@1.0.0",
      );
      assert.equal(x.presence, "unknown", JSON.stringify(more));
    }
    const other = json({ dependencies: { a: "1.0.0" }, overrides: { b: "2.0.0" } });
    assert.equal(answer(read({ "package.json": other }), "a@1.0.0").presence, "present");
  });
  it("finds a dependency declared with the npm: protocol of Yarn", () => {
    const deps = { a: "npm:^1.0.0", b: "npm:2.0.0", c: "npm:real@^3.0.0", d: "npm:@s/real", e: "npm:7zip-bin@5.0.0" };
    const a = read({ "package.json": json({ dependencies: deps }), "yarn.lock": "__metadata:\n  version: 8\n" });
    for (const name of ["a", "b", "real", "@s/real", "7zip-bin"])
      assert.equal(answer(a, name).presence, "present", name);
    assert.equal(answer(a, "a").ecosystems[0].versions[0].spec, "^1.0.0");
  });

  it("still asks for the lockfile of a package that the unread one does not cover", () => {
    const files = {
      "package.json": json({}),
      "pnpm-lock.yaml":
        "---\nlockfileVersion: '9.0'\nimporters:\n\n  .:\n    configDependencies: {}\n\npackages: {}\n---\nlockfileVersion: '9.0'\nimporters:\n\n  .: {}\n\n  packages/m:\n    dependencies: {}\n\npackages:\n\n  zzz@1.0.0: {}\n",
      "packages/m/package.json": '{"name":"m","dependencies":{"w":"^1.0.0"}}',
      "tools/package.json": '{"name":"tools","dependencies":{"w":"^1.0.0"}}',
    };
    assert.deepEqual(
      read(files).unread.map((u) => [u.path, u.run]),
      [
        ["pnpm-lock.yaml", "pnpm list -r --depth Infinity"],
        ["tools/package.json", "cd tools && npm install --package-lock-only"],
      ],
    );
  });
  it("knows the workspaces of Yarn", () => {
    const files = {
      "package.json": json({ workspaces: ["packages/*"] }),
      "yarn.lock": "# yarn lockfile v1\n",
      "packages/m/package.json": '{"name":"m","dependencies":{"w":"^1.0.0"}}',
    };
    assert.deepEqual(
      read(files).unread.map((u) => u.path),
      ["yarn.lock"],
    );
  });
  it("does not suggest a lockfile it would not read", () => {
    const run = (packageManager: string) =>
      read({ "package.json": json({ packageManager, dependencies: { w: "^1.0.0" } }) }).unread[0].run;
    assert.equal(run("pnpm@9.0.0"), "pnpm list -r --depth Infinity");
    assert.equal(run("yarn@1.22.0"), "yarn list");
    assert.equal(run("yarn@4.1.0"), "yarn info --all --recursive --name-only");
    assert.equal(run("npm@11.0.0"), "npm install --package-lock-only");
  });

  it("records in the SBOM what is missing from it", () => {
    const files = {
      ...npm,
      "go.mod": "module m\nrequire x.y/z v1.0.0\n",
      "examples/x/yarn.lock": "# yarn lockfile v1\n",
    };
    const { properties } = toCycloneDX(sbomModel(read(files)), { name: "t", version: "0" }).metadata;
    assert.deepEqual(
      properties.filter((p) => p.name === "isaribi:notRead").map((p) => p.value),
      ["go.mod: unsupported"],
    );
  });
  it("does not say no for examples it could not read", () => {
    const x = answer(read({ ...npm, "examples/x/yarn.lock": "# yarn lockfile v1\n" }), "zzz");
    assert.equal(x.presence, "absent");
    assert.equal(summarize(x).state, "noOutsideUnsure");
    assert.match(render(x), /not in the product.*could not confirm for examples/);
    assert.equal(summarize(answer(read(npm), "zzz")).state, "no");
  });
});
