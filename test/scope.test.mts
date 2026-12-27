// Production or development: only what the package manager's files state. A name such as requirements-dev.txt is a guess.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toCycloneDX } from "../src/sbom-export.mts";
import { sbomModel } from "../src/sbom-model.mts";
import { answer } from "../web/src/answer.js";
import { analyzeEvery as analyze, npmLock, repo } from "./helpers.mts";

type Files = Record<string, string>;
const lockedDev = (dir: string) => ({
  [`${dir}package.json`]: '{"name":"a","devDependencies":{"z":"1.0.0"}}',
  [`${dir}package-lock.json`]: npmLock({
    "": { name: "a", devDependencies: { z: "1.0.0" } },
    "node_modules/z": { version: "1.0.0", dev: true },
  }),
});
const py = (rest: string) => ({ "pyproject.toml": `[project]\nname = "p"\n${rest}` });
const dep = (rest = "") => `<dependency><groupId>g</groupId><artifactId>z</artifactId>${rest}</dependency>`;
const pom = (body: string, name = "m") =>
  `<project><groupId>x</groupId><artifactId>${name}</artifactId><version>1</version>${body}</project>`;
const deps = (body: string) => `<dependencies>${body}</dependencies>`;
const managed = (body: string) => `<dependencyManagement>${deps(body)}</dependencyManagement>`;
const parent = (g: string) =>
  `<parent><groupId>${g}</groupId><artifactId>top</artifactId><version>1</version></parent>`;
const V = "<version>1.0</version>";
const TEST = "<scope>test</scope>";
// "empty=" names the locked configurations that hold nothing
const gradle = (confs: string, build = "", empty = "runtimeClasspath") => ({
  "build.gradle": build,
  "gradle.lockfile": `g:z:1.0=${confs}\nempty=${empty}\n`,
});
const catalog = '[libraries]\nz = "g:z:1.0"\n[bundles]\nnet = ["z"]\n';
const poetryLock = (body: string) => ({
  "pyproject.toml":
    '[tool.poetry]\nname = "p"\n[tool.poetry.dependencies]\nb = "1.0"\n[tool.poetry.group.dev.dependencies]\nz = "*"\n',
  "poetry.lock": body,
});
const uv = (section: string) => ({
  ...py(""),
  "uv.lock": `version = 1\n[[package]]\nname = "p"\nversion = "1"\nsource = { virtual = "." }\n${section}\n[[package]]\nname = "z"\nversion = "1.0"\nsource = { registry = "x" }\n`,
});

const cases: [string, Files, "prod" | "dev" | "unknown", string?][] = [
  ["requirements.txt", { "requirements.txt": "z==1.0\n" }, "unknown"],
  ["requirements-dev.txt", { "requirements-dev.txt": "z==1.0\n" }, "unknown"],
  ["docs/requirements.txt", { "docs/requirements.txt": "z==1.0\n" }, "unknown"],
  ["project dependencies", py('dependencies = ["z==1.0"]\n'), "prod"],
  ["the dev group", py('[dependency-groups]\ndev = ["z==1.0"]\n'), "dev"],
  ["uv's dev-dependencies", py('[tool.uv]\ndev-dependencies = ["z==1.0"]\n'), "dev"],
  ["another group", py('[dependency-groups]\ntest = ["z==1.0"]\n'), "unknown"],
  ["an extra", py('[project.optional-dependencies]\ntest = ["z==1.0"]\n'), "unknown"],
  ["the dev group in uv.lock only", uv('[package.dev-dependencies]\ndev = [{ name = "z" }]'), "dev"],
  ["another group in uv.lock only", uv('[package.dev-dependencies]\ntest = [{ name = "z" }]'), "unknown"],
  ["Poetry's main", { "pyproject.toml": '[tool.poetry]\nname = "p"\n[tool.poetry.dependencies]\nz = "1.0"\n' }, "prod"],
  [
    "Poetry's dev group",
    { "pyproject.toml": '[tool.poetry]\nname = "p"\n[tool.poetry.group.dev.dependencies]\nz = "1.0"\n' },
    "dev",
  ],
  [
    "another Poetry group",
    { "pyproject.toml": '[tool.poetry]\nname = "p"\n[tool.poetry.group.docs.dependencies]\nz = "1.0"\n' },
    "unknown",
  ],
  ["Maven, scope test", { "pom.xml": pom(deps(dep(V + TEST))) }, "dev", "g:z"],
  ["Maven, no scope", { "pom.xml": pom(deps(dep(V))) }, "prod", "g:z"],
  [
    "Maven, scope test from a parent in the repository",
    { "pom.xml": pom(managed(dep(V + TEST)), "top"), "m/pom.xml": pom(parent("x") + deps(dep())) },
    "dev",
    "g:z",
  ],
  [
    "Maven, own scope over the parent's",
    {
      "pom.xml": pom(managed(dep(V + TEST)), "top"),
      "m/pom.xml": pom(parent("x") + deps(dep("<scope>compile</scope>"))),
    },
    "prod",
    "g:z",
  ],
  [
    "Maven, only the test-jar is managed for tests",
    {
      "pom.xml": pom(
        managed(dep(V) + dep(`${V}<type>test-jar</type>${TEST}`) + dep(`${V}<classifier>tests</classifier>${TEST}`)) +
          deps(dep()),
      ),
    },
    "prod",
    "g:z",
  ],
  [
    "Maven, managed again by the child",
    {
      "pom.xml": pom(managed(dep(V + TEST)), "top"),
      "m/pom.xml": pom(parent("x") + managed(dep("<version>2.0</version>")) + deps(dep())),
    },
    "prod",
    "g:z",
  ],
  [
    "Maven, managed for tests in a profile only",
    { "pom.xml": pom(`<profiles><profile>${managed(dep(V + TEST))}</profile></profiles>${deps(dep(V))}`) },
    "prod",
    "g:z",
  ],
  [
    "Maven, for tests, but not in a profile",
    { "pom.xml": pom(`${deps(dep(V + TEST))}<profiles><profile>${deps(dep(V))}</profile></profiles>`) },
    "unknown",
    "g:z",
  ],
  [
    "Maven, in a profile only",
    { "pom.xml": pom(`<profiles><profile>${deps(dep(V))}</profile></profiles>`) },
    "unknown",
    "g:z",
  ],
  ["Maven, left to a parent elsewhere", { "pom.xml": pom(parent("other") + deps(dep())) }, "unknown", "g:z"],
  ["Gradle, test class paths only", gradle("testCompileClasspath,testRuntimeClasspath"), "dev", "g:z"],
  ["Gradle, a production class path", gradle("runtimeClasspath,testRuntimeClasspath"), "prod", "g:z"],
  ["Gradle, the project's own configuration", gradle("latestDepsClasspath"), "unknown", "g:z"],
  [
    "Gradle, production not locked but declared",
    gradle("testRuntimeClasspath", 'dependencies { implementation("g:z:1.0") }\n', ""),
    "prod",
    "g:z",
  ],
  ["Gradle, production not locked", gradle("testRuntimeClasspath", "", ""), "unknown", "g:z"],
  [
    "Gradle, a release configuration too",
    { "build.gradle": 'dependencies {\n  testImplementation("g:z:1.0")\n  releaseImplementation("g:z:1.0")\n}\n' },
    "prod",
    "g:z",
  ],
  [
    "Gradle, a configuration of its own too",
    { "build.gradle": 'dependencies {\n  testImplementation("g:z:1.0")\n  paidImplementation("g:z:1.0")\n}\n' },
    "unknown",
    "g:z",
  ],
  [
    "Gradle, in a bundle of the catalog too",
    {
      "build.gradle": "dependencies {\n  testImplementation(libs.z)\n  implementation(libs.bundles.net)\n}\n",
      "gradle/libs.versions.toml": catalog,
    },
    "prod",
    "g:z",
  ],
  [
    "uv, a dependency that is also in the dev group",
    {
      "pyproject.toml": '[project]\nname = "p"\ndynamic = ["dependencies"]\n[dependency-groups]\ndev = ["z"]\n',
      "uv.lock": uv('dependencies = [{ name = "z" }]\n[package.dev-dependencies]\ndev = [{ name = "z" }]')["uv.lock"],
    },
    "prod",
  ],
  [
    "uv, the dev group included in another",
    {
      "pyproject.toml":
        '[project]\nname = "p"\n[dependency-groups]\ndev = ["z"]\nserver = [{ include-group = "dev" }]\n',
      "uv.lock": uv('[package.dev-dependencies]\ndev = [{ name = "z" }]\nserver = [{ name = "z" }]')["uv.lock"],
    },
    "unknown",
  ],
  [
    "Poetry, two versions of one package",
    poetryLock(
      '[[package]]\nname = "b"\nversion = "1.0"\n[package.dependencies]\nz = ">=1"\n[[package]]\nname = "z"\nversion = "1.0"\n[[package]]\nname = "z"\nversion = "2.0"\n',
    ),
    "prod",
    "z@2.0",
  ],
  [
    "Yarn 4, a version set by resolutions",
    {
      "package.json":
        '{"name":"r","dependencies":{"b":"1.0.0"},"devDependencies":{"z":"1.2.3"},"resolutions":{"z":"1.2.3"}}',
      "yarn.lock":
        '__metadata:\n  version: 8\n\n"b@npm:1.0.0":\n  version: 1.0.0\n  resolution: "b@npm:1.0.0"\n  dependencies:\n    z: "npm:^1.0.0"\n\n"r@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "r@workspace:."\n\n"z@npm:1.2.3":\n  version: 1.2.3\n  resolution: "z@npm:1.2.3"\n',
    },
    "prod",
  ],
  [
    "npm, for development, without a lockfile to rule out the others",
    { "package.json": '{"name":"r","dependencies":{"b":"1.0.0"},"devDependencies":{"z":"1.0.0"}}' },
    "unknown",
  ],
  [
    "npm, nothing but development, without a lockfile",
    { "package.json": '{"name":"r","devDependencies":{"z":"1.0.0"}}' },
    "dev",
  ],
  [
    "npm, for development, but the package next to it has other dependencies and no lockfile",
    {
      "a/package.json": '{"name":"a","devDependencies":{"z":"1.0.0"}}',
      "b/package.json": '{"name":"b","dependencies":{"w":"1.0.0"}}',
    },
    "unknown",
  ],
  [
    "npm, locked for development, next to a package without a lockfile",
    { ...lockedDev("a/"), "b/package.json": '{"name":"b","dependencies":{"w":"1.0.0"}}' },
    "unknown",
  ],
  [
    "npm, locked for development, next to a package whose lockfile is broken",
    { ...lockedDev("a/"), "b/package.json": '{"name":"b","dependencies":{"w":"1.0.0"}}', "b/package-lock.json": "{" },
    "unknown",
  ],
  [
    "npm, locked for development, next to a Python package without a lockfile",
    { ...lockedDev("a/"), "b/pyproject.toml": '[project]\nname = "b"\ndependencies = ["w"]\n' },
    "dev",
  ],
  [
    "npm, moved to production, but the lockfile is older",
    { ...lockedDev(""), "package.json": '{"name":"r","dependencies":{"z":"1.0.0"}}' },
    "prod",
  ],
  [
    "npm, without a lockfile, next to a production dependency kept in the repository",
    {
      "package.json": '{"name":"r","dependencies":{"x":"file:./vendor/x"},"devDependencies":{"z":"1.0.0"}}',
      "vendor/x/package.json": '{"name":"x","dependencies":{"z":"1.0.0"}}',
    },
    "unknown",
  ],
  [
    "Cargo, without a lockfile, next to a production dependency kept in the repository",
    {
      "Cargo.toml":
        '[package]\nname = "r"\n[dependencies]\nx = { path = "vendor/x" }\n[dev-dependencies]\nz = "1.0.0"\n',
      "vendor/x/Cargo.toml": '[package]\nname = "x"\n[dependencies]\nz = "1.0.0"\n',
    },
    "unknown",
  ],
  [
    "Python, the dependencies are in setup.py",
    {
      "pyproject.toml": '[project]\nname = "p"\ndynamic = ["dependencies"]\n[dependency-groups]\ndev = ["z==1.0"]\n',
      "setup.py": "setup(install_requires=['z'])\n",
    },
    "unknown",
  ],
  [
    "Python, the dependencies are in setup.cfg",
    { ...py('[dependency-groups]\ndev = ["z==1.0"]\n'), "setup.cfg": "[options]\ninstall_requires =\n  z\n" },
    "unknown",
  ],
  [
    "Python, there is a Pipfile",
    { ...py('[dependency-groups]\ndev = ["z==1.0"]\n'), Pipfile: '[packages]\nz = "*"\n' },
    "unknown",
  ],
  [
    "uv, moved to production, but the lockfile is older",
    {
      ...py('dependencies = ["z"]\n'),
      "uv.lock": uv('[package.dev-dependencies]\ndev = [{ name = "z" }]')["uv.lock"],
    },
    "prod",
  ],
  [
    "uv, dependencies in setup.py, but all in the lockfile",
    {
      "pyproject.toml": '[project]\nname = "p"\ndynamic = ["dependencies"]\n[dependency-groups]\ndev = ["z"]\n',
      "setup.py": "setup()\n",
      "uv.lock": uv('[package.dev-dependencies]\ndev = [{ name = "z" }]')["uv.lock"],
    },
    "dev",
  ],
  [
    "Maven, only the test-jar is for tests",
    {
      "pom.xml": pom(
        deps(
          `${dep(`${V}<type>test-jar</type>${TEST}`)}<dependency><groupId>g</groupId><artifactId>w</artifactId>${V}</dependency>`,
        ),
      ),
    },
    "unknown",
    "g:z",
  ],
  [
    "Maven, for tests, next to a compile dependency",
    {
      "pom.xml": pom(
        deps(`${dep(V + TEST)}<dependency><groupId>g</groupId><artifactId>w</artifactId>${V}</dependency>`),
      ),
    },
    "dev",
    "g:z",
  ],
  [
    "Gradle, next to a production dependency isaribi cannot tell",
    {
      "b/build.gradle": "",
      "build.gradle":
        'dependencies {\n  implementation(project(":b"))\n  implementation(deps.other)\n  testImplementation("g:z:1.0")\n}\n',
    },
    "unknown",
    "g:z",
  ],
  [
    "Gradle, declared for tests but also brought into production",
    gradle("runtimeClasspath,testRuntimeClasspath", 'dependencies { testImplementation("g:z:1.0") }\n'),
    "prod",
    "g:z",
  ],
  [
    "production and unknown together",
    py('dependencies = ["z==1.0"]\n[dependency-groups]\ntest = ["z==1.0"]\n'),
    "prod",
  ],
  ["unknown and development together", py('[dependency-groups]\ntest = ["z==1.0"]\ndev = ["z==1.0"]\n'), "unknown"],
];

describe("production or development, as stated", () => {
  for (const [label, files, want, name = "z"] of cases)
    it(`${label}: ${want}`, () => {
      const a = analyze(repo(files), { source: "worktree" });
      assert.equal(answer(a, name).ecosystems[0]?.scope, want);
      const c = toCycloneDX(sbomModel(a), { name: "t", version: "0" }).components.find(
        (x) => "purl" in x && /[/]z@/.test(x.purl ?? ""),
      );
      if (c)
        assert.equal(
          "scope" in c ? c.scope : undefined,
          { prod: "required", dev: "excluded", unknown: undefined }[want],
        );
    });
});

// npm install --omit=dev keeps these, and marks them "devOptional" in the lockfile
describe("an optional peer dependency in package-lock.json", () => {
  const files = (root: object, user: object) => ({
    "package.json": JSON.stringify({ name: "r", ...root }),
    "package-lock.json": npmLock({
      "": root,
      "node_modules/user": {
        version: "1.0.0",
        peerDependencies: { ts: "*" },
        peerDependenciesMeta: { ts: { optional: true } },
        ...user,
      },
      "node_modules/ts": { version: "6.0.0", dependencies: { bin: "6.0.0" } },
      "node_modules/bin": { version: "6.0.0" },
    }),
  });
  const scope = (f: Files, name: string) => answer(analyze(repo(f), { source: "worktree" }), name).ecosystems[0].scope;

  it("is production when a production package may use it", () => {
    const f = files({ dependencies: { user: "1.0.0" }, devDependencies: { ts: "6.0.0" } }, {});
    assert.equal(scope(f, "ts"), "prod");
    assert.equal(scope(f, "bin"), "prod");
  });
  it("stays development-only when only development packages may use it", () => {
    const f = files({ devDependencies: { user: "1.0.0", ts: "6.0.0" } }, { dev: true });
    assert.equal(scope(f, "ts"), "dev");
    assert.equal(scope(f, "bin"), "dev");
  });
  it("does not add a package that is not installed", () => {
    const root = { dependencies: { user: "1.0.0" } };
    const lock = npmLock({
      "": root,
      "node_modules/user": {
        version: "1.0.0",
        peerDependencies: { ts: "*" },
        peerDependenciesMeta: { ts: { optional: true } },
      },
    });
    const f = { "package.json": JSON.stringify({ name: "r", ...root }), "package-lock.json": lock };
    assert.equal(answer(analyze(repo(f), { source: "worktree" }), "ts").presence, "absent");
  });
});

it("reads a pom.xml that quotes its values with CDATA", () => {
  const quoted = dep(V).replace("<groupId>g<", "<groupId><![CDATA[g]]><");
  const a = analyze(repo({ "pom.xml": pom(deps(quoted)) }), { source: "worktree" });
  assert.equal(answer(a, "g:z@1.0").presence, "present");
});
