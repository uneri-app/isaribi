// Answers for small repositories whose contents are known.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Answer, answer, toHits } from "../web/src/answer.js";
import { analyzeEvery as analyze, npmLock, repo } from "./helpers.mts";

const npmA = {
  "package.json": JSON.stringify({ name: "r", dependencies: { a: "1.0.0" } }),
  "package-lock.json": npmLock({
    "": { name: "r", dependencies: { a: "1.0.0" } },
    "node_modules/a": { version: "1.0.0" },
  }),
};
const under = (dir: string, files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([p, t]) => [`${dir}/${p}`, t]));

describe("reading the repository", () => {
  it("reads the worktree of a repository without commits", () => {
    const a = analyze(repo(npmA, { commit: false }), { source: "worktree" });

    assert.equal(a.head, "");
    assert.equal(a.locks.length, 1);
  });

  for (const source of ["worktree", "head"] as const)
    it(`reads a non-ASCII path (${source})`, () => {
      const a = analyze(repo(under("é", npmA)), { source });

      assert.deepEqual(
        a.pkgs.map((p) => p.dir),
        ["é"],
      );
    });
});

const read = (files: Record<string, string>) => analyze(repo(files), { source: "worktree" });
const versions = (x: Answer) => x.ecosystems.flatMap((e) => e.versions.map((v) => v.version)).sort();

// r -> a@1.0.0, r -> b@1.0.0 -> a@2.0.0
const twoVersions = {
  "package.json": JSON.stringify({ name: "r", dependencies: { a: "1.0.0", b: "1.0.0" } }),
  "package-lock.json": npmLock({
    "": { name: "r", dependencies: { a: "1.0.0", b: "1.0.0" } },
    "node_modules/a": { version: "1.0.0" },
    "node_modules/b": { version: "1.0.0", dependencies: { a: "2.0.0" } },
    "node_modules/b/node_modules/a": { version: "2.0.0" },
  }),
};
const npmRepo = (root: object, packages: Record<string, object>) => ({
  "package.json": JSON.stringify({ name: "r", ...root }),
  "package-lock.json": npmLock({ "": { name: "r", ...root }, ...packages }),
});
const crate = (name: string, version: string, deps: string[] = []) =>
  `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+x"\ndependencies = ${JSON.stringify(deps)}\n`;
const cargoLock = (root: string, deps: string[], ...crates: string[]) =>
  `version = 4\n[[package]]\nname = "${root}"\nversion = "0.1.0"\ndependencies = ${JSON.stringify(deps)}\n${crates.join("")}`;

describe("versions", () => {
  const a = read(twoVersions);

  it("lists every installed version with a path", () => {
    const x = answer(a, "a");

    assert.equal(x.presence, "present");
    assert.deepEqual(versions(x), ["1.0.0", "2.0.0"]);
    assert.deepEqual(x.ecosystems[0].versions.find((v) => v.version === "2.0.0")?.paths[0].path, [
      "b@1.0.0",
      "a@2.0.0",
    ]);
  });

  it("answers only the asked version", () => assert.deepEqual(versions(answer(a, "a@2.0.0")), ["2.0.0"]));

  it("says absent for a version that is not installed, and lists the others", () => {
    const x = answer(a, "a@9.9.9");

    assert.equal(x.presence, "absent");
    assert.deepEqual(x.ecosystems, []);
    assert.deepEqual(x.otherVersions.map((v) => v.version).sort(), ["1.0.0", "2.0.0"]);
  });

  it("says absent for a name that is not installed", () => assert.equal(answer(a, "zzz").presence, "absent"));

  it("does not call a partial version absent", () => assert.equal(answer(a, "a@1").error, "partial-version"));

  it("finds a scoped package with and without a version", () => {
    const s = read(npmRepo({ dependencies: { "@s/a": "1.0.0" } }, { "node_modules/@s/a": { version: "1.0.0" } }));

    assert.deepEqual(versions(answer(s, "@s/a@1.0.0")), ["1.0.0"]);
    assert.deepEqual(versions(answer(s, "@s/a")), ["1.0.0"]);
  });

  it("separates npm from crates.io", () => {
    const mixed = read({
      ...under("web", {
        "package.json": JSON.stringify({ name: "w", dependencies: { semver: "7.0.0" } }),
        "package-lock.json": npmLock({
          "": { name: "w", dependencies: { semver: "7.0.0" } },
          "node_modules/semver": { version: "7.0.0" },
        }),
      }),
      "Cargo.toml": '[package]\nname = "c"\n[dependencies]\nsemver = "1"\n',
      "Cargo.lock": cargoLock("c", ["semver"], crate("semver", "1.0.27")),
    });

    assert.deepEqual(
      answer(mixed, "semver").ecosystems.map((e) => [e.eco, e.versions[0].version]),
      [
        ["crates.io", "1.0.27"],
        ["npm", "7.0.0"],
      ],
    );
  });

  it("treats - and _ in a crate name as the same", () => {
    const c = read({
      "Cargo.toml": '[package]\nname = "c"\n[dependencies]\nserde_json = "1"\n',
      "Cargo.lock": cargoLock("c", ["serde_json"], crate("serde_json", "1.0.1")),
    });

    assert.equal(answer(c, "serde-json").presence, "present");
  });

  it("reaches a version through an internal package", () => {
    const root = { name: "root", private: true, workspaces: ["app", "lib"] };
    const ws = read({
      "package.json": JSON.stringify(root),
      "app/package.json": JSON.stringify({ name: "app", dependencies: { lib: "*" } }),
      "lib/package.json": JSON.stringify({ name: "lib", dependencies: { a: "1.0.0" } }),
      "package-lock.json": npmLock({
        "": root,
        app: { name: "app", dependencies: { lib: "*" } },
        lib: { name: "lib", dependencies: { a: "1.0.0" } },
        "node_modules/app": { resolved: "app", link: true },
        "node_modules/lib": { resolved: "lib", link: true },
        "node_modules/a": { version: "1.0.0" },
      }),
    });

    assert.deepEqual(
      answer(ws, "a")
        .ecosystems[0].versions[0].paths.map((p) => [p.pkg, p.via])
        .sort(),
      [
        ["app", "lib"],
        ["lib", null],
      ],
    );
  });
});

// The manifest declares b as an alias of a@1.0.0
const aliasRepos = (section: "dependencies" | "devDependencies"): Record<string, Record<string, string>> => {
  const root = { [section]: { b: "npm:a@1.0.0" } };
  const manifest = { "package.json": JSON.stringify({ name: "r", ...root }) };
  return {
    "package-lock.json": npmRepo(root, { "node_modules/b": { name: "a", version: "1.0.0" } }),
    "pnpm-lock.yaml": {
      ...manifest,
      "pnpm-lock.yaml": `lockfileVersion: '9.0'\nimporters:\n  .:\n    ${section}:\n      b:\n        specifier: npm:a@1.0.0\n        version: a@1.0.0\npackages:\n  a@1.0.0:\n    resolution: {integrity: x}\nsnapshots:\n  a@1.0.0: {}\n`,
    },
    "yarn v1": {
      ...manifest,
      "yarn.lock":
        '# yarn lockfile v1\n\n"b@npm:a@1.0.0":\n  version "1.0.0"\n  resolved "https://example.invalid/a.tgz"\n',
    },
    "yarn berry": {
      ...manifest,
      "yarn.lock":
        '__metadata:\n  version: 8\n\n"b@npm:a@1.0.0":\n  version: 1.0.0\n  resolution: "a@npm:1.0.0"\n  languageName: node\n  linkType: hard\n\n"r@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "r@workspace:."\n  dependencies:\n    b: "npm:a@1.0.0"\n  languageName: unknown\n  linkType: soft\n',
    },
  };
};
const optional = npmRepo(
  { optionalDependencies: { o: "1.0.0" } },
  { "node_modules/o": { version: "1.0.0", optional: true } },
);
const orphan = npmRepo({}, { "node_modules/z": { version: "1.0.0" } });

describe("everything the lockfile lists is present", () => {
  for (const [kind, files] of Object.entries(aliasRepos("dependencies")))
    it(`finds an aliased package by its real name (${kind})`, () => {
      const x = answer(read(files), "a@1.0.0");

      assert.equal(x.presence, "present");
      assert.deepEqual(x.ecosystems[0].versions[0].paths[0]?.path, ["a@1.0.0"]);
    });

  it("finds an auto-installed peer dependency, with its path", () => {
    const x = answer(
      read(
        npmRepo(
          { dependencies: { b: "1.0.0" } },
          {
            "node_modules/b": { version: "1.0.0", peerDependencies: { p: "^1" } },
            "node_modules/p": { version: "1.0.0", peer: true },
          },
        ),
      ),
      "p@1.0.0",
    );

    assert.deepEqual(x.ecosystems[0]?.versions[0].paths[0]?.path, ["b@1.0.0", "p@1.0.0"]);
  });

  it("finds an optional dependency", () => assert.equal(answer(read(optional), "o@1.0.0").presence, "present"));

  it("reads package-lock.json version 1", () => {
    const a = read({
      "package.json": JSON.stringify({ name: "r", dependencies: { b: "1.0.0" } }),
      "package-lock.json": JSON.stringify({
        name: "r",
        lockfileVersion: 1,
        dependencies: { b: { version: "1.0.0", dependencies: { a: { version: "2.0.0" } } } },
      }),
    });

    assert.equal(answer(a, "a@2.0.0").presence, "present");
    assert.equal(answer(a, "b@1.0.0").presence, "present");
  });

  it("reports a locked package no path reaches as present with an unknown scope", () => {
    const x = answer(read(orphan), "z@1.0.0");

    assert.equal(x.presence, "present");
    assert.equal(x.ecosystems[0].scope, "unknown");
    assert.deepEqual(x.ecosystems[0].versions[0].paths, []);
  });

  it("decides presence from the lockfile's list, not from the graph", () => {
    const a = read(npmA);

    assert.equal(answer({ ...a, inventory: [] }, "a").presence, "absent");
  });

  it("does not list internal packages as external ones", () => {
    const c = read({
      "Cargo.toml": '[package]\nname = "c"\n',
      "Cargo.lock": cargoLock("c", []),
    });

    assert.deepEqual([answer(c, "c").presence, answer(c, "c").ecosystems], ["own", []]);
  });
});

const scopeOf = (a: Parameters<typeof answer>[0], q: string) => answer(a, q).ecosystems[0]?.scope;
const cargoRepo = (manifest: string, ...lock: Parameters<typeof cargoLock>) => ({
  "Cargo.toml": manifest,
  "Cargo.lock": cargoLock(...lock),
});
// biome declares criterion this way: the manifest's name is not the name in the lockfile
const renamed = {
  "Cargo.toml":
    '[workspace]\nmembers = ["m"]\n[workspace.dependencies]\ncriterion = { package = "codspeed", version = "1" }\n',
  "m/Cargo.toml": '[package]\nname = "m"\n[dev-dependencies]\ncriterion = { workspace = true }\n',
  "Cargo.lock": cargoLock("m", ["codspeed"], crate("codspeed", "1.0.0", ["approx"]), crate("approx", "0.5.1")),
};
const goMod = {
  "go.mod": "module example.invalid/m\ngo 1.22\nrequire github.com/stretchr/testify v1.9.0\n",
};
const mixedSemver = {
  "package.json": JSON.stringify({ name: "w", devDependencies: { semver: "7.0.0" } }),
  "package-lock.json": npmLock({
    "": { name: "w", devDependencies: { semver: "7.0.0" } },
    "node_modules/semver": { version: "7.0.0", dev: true },
  }),
  ...cargoRepo('[package]\nname = "c"\n[dependencies]\nsemver = "1"\n', "c", ["semver"], crate("semver", "1.0.27")),
};

describe("production or development", () => {
  for (const [kind, files] of Object.entries(aliasRepos("devDependencies")))
    it(`keeps an aliased dev dependency dev-only (${kind})`, () => assert.equal(scopeOf(read(files), "a"), "dev"));

  it("follows a crate renamed in the workspace table", () => assert.equal(scopeOf(read(renamed), "approx"), "dev"));

  it("keeps the tables of two Cargo workspaces apart", () => {
    const other = Object.fromEntries(
      Object.entries(under("other", renamed)).map(([p, t]) => [p, t.replaceAll("codspeed", "plain")]),
    );

    assert.equal(scopeOf(read({ ...renamed, ...other }), "codspeed"), "dev");
    assert.equal(scopeOf(read({ ...renamed, ...other }), "plain"), "dev");
  });

  it("says prod when both a dev and a prod path exist", () => {
    const root = { dependencies: { b: "1.0.0" }, devDependencies: { a: "1.0.0" } };
    const both = npmRepo(root, {
      "node_modules/a": { version: "1.0.0" },
      "node_modules/b": { version: "1.0.0", dependencies: { a: "1.0.0" } },
    });

    assert.equal(scopeOf(read(both), "a"), "prod");
  });

  it("judges npm and crates.io separately", () => {
    const by = Object.fromEntries(answer(read(mixedSemver), "semver").ecosystems.map((e) => [e.eco, e.scope]));

    assert.deepEqual(by, { npm: "dev", "crates.io": "prod" });
  });

  it("does not guess the scope of a Go module", () =>
    assert.equal(scopeOf(read(goMod), "github.com/stretchr/testify"), "unknown"));

  it("does not present an indirect Go module as a direct dependency", () => {
    const files = {
      "go.mod":
        "module example.invalid/m\ngo 1.22\nrequire (\n\texample.invalid/a v1.0.0\n\texample.invalid/b v1.0.0 // indirect\n)\n",
    };
    const hit = (q: string) => answer(read(files), q).ecosystems[0].versions[0];

    assert.equal(hit("example.invalid/a").paths.length, 1);
    assert.deepEqual(hit("example.invalid/b").paths, []);
    assert.equal(hit("example.invalid/b").scope, "unknown");
  });

  it("keeps a peer reached only through a dev dependency dev-only", () => {
    const devPeer = npmRepo(
      { devDependencies: { b: "1.0.0" } },
      {
        "node_modules/b": { version: "1.0.0", peerDependencies: { p: "^1" } },
        "node_modules/p": { version: "1.0.0", peer: true, dev: true },
      },
    );

    assert.equal(scopeOf(read(devPeer), "p"), "dev");
  });

  it("treats an optional dependency as prod", () => assert.equal(scopeOf(read(optional), "o"), "prod"));

  it("treats a build dependency of a crate as prod", () => {
    const c = cargoRepo('[package]\nname = "c"\n[build-dependencies]\ncc = "1"\n', "c", ["cc"], crate("cc", "1.0.0"));

    assert.equal(scopeOf(read(c), "cc"), "prod");
  });

  it("turns a dev-only hit into a production one through a production internal dependency", () => {
    const app = { name: "app", dependencies: { lib: "*" }, devDependencies: { a: "1.0.0" } };
    const lib = { name: "lib", dependencies: { a: "1.0.0" } };
    const ws = read({
      "package.json": JSON.stringify({ name: "root", workspaces: ["app", "lib"] }),
      "app/package.json": JSON.stringify(app),
      "lib/package.json": JSON.stringify(lib),
      "package-lock.json": npmLock({
        "": { name: "root", workspaces: ["app", "lib"] },
        app,
        lib,
        "node_modules/lib": { resolved: "lib", link: true },
        "node_modules/a": { version: "1.0.0" },
      }),
    });
    const path = answer(ws, "a").ecosystems[0].versions[0].paths.find((p) => p.pkg === "app");

    assert.deepEqual([path?.scope, path?.via], ["prod", "lib"]);
  });

  it("judges a package without a lockfile by its manifest", () => {
    const pom = `<project><groupId>g</groupId><artifactId>m</artifactId><version>1</version><dependencies>
      <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13</version><scope>test</scope></dependency>
      </dependencies></project>`;

    assert.equal(scopeOf(read({ "pom.xml": pom }), "junit:junit"), "dev");
  });
});

const why = (x: Answer) => x.unread.map((u) => [u.path, u.why]);
const withGemfile = { ...npmA, "Gemfile.lock": "GEM\n  specs:\n    rails (7.0.0)\n" };
const noLock = { "package.json": JSON.stringify({ name: "r", dependencies: { a: "^1.0.0" } }) };
const pomWith = (body: string) =>
  `<project><groupId>x</groupId><artifactId>m</artifactId><version>1</version>${body}</project>`;

describe("what could not be read", () => {
  it("cannot tell when a lockfile is unsupported", () => {
    const x = answer(read(withGemfile), "rails");

    assert.equal(x.presence, "unknown");
    assert.deepEqual(why(x), [["Gemfile.lock", "unsupported"]]);
  });

  it("cannot tell about another version either", () =>
    assert.equal(answer(read(withGemfile), "a@9.9.9").presence, "unknown"));

  it("still says present, and shows what it could not read", () => {
    const x = answer(read(withGemfile), "a");

    assert.equal(x.presence, "present");
    assert.equal(x.unread.length, 1);
  });

  it("survives a truncated lockfile", () => {
    const files = { ...npmA, "package-lock.json": npmA["package-lock.json"].slice(0, 40) };

    assert.deepEqual(why(answer(read(files), "a@1.0.0")), [["package-lock.json", "broken"]]);
    assert.equal(answer(read(files), "indirect").presence, "unknown");
  });

  it("reports a lockfile with conflict markers", () => {
    const files = { ...noLock, "yarn.lock": '# yarn lockfile v1\n<<<<<<< HEAD\n"a@^1.0.0":\n  version "1.0.0"\n' };

    assert.deepEqual(why(answer(read(files), "zzz")), [["yarn.lock", "broken"]]);
  });

  it("reports a manifest it cannot parse", () => {
    const x = answer(read({ "package.json": '{ "name": ' }), "zzz");

    assert.equal(x.presence, "unknown");
    assert.deepEqual(why(x), [["package.json", "broken"]]);
  });

  it("cannot tell about indirect dependencies without a lockfile", () => {
    const x = answer(read(noLock), "zzz");

    assert.equal(x.presence, "unknown");
    assert.deepEqual(why(x), [["package.json", "no-lockfile"]]);
  });

  it("knows the name but not the version of an unlocked range", () => {
    const a = read(noLock);

    assert.equal(answer(a, "a").presence, "present");
    assert.deepEqual(
      answer(a, "a").ecosystems[0].versions.map((v) => [v.version, v.spec]),
      [[null, "^1.0.0"]],
    );
    assert.equal(answer(a, "a@1.0.5").presence, "unknown");
    assert.equal(answer(a, "a@1.0.5").ecosystems.length, 1);
  });

  it("finds an unlocked alias by its real name", () => {
    const x = answer(read({ "package.json": JSON.stringify({ name: "r", dependencies: { b: "npm:a@1.0.0" } }) }), "a");

    assert.equal(x.ecosystems[0]?.versions[0].version, "1.0.0");
  });

  it("does the same for a Maven version managed by an external parent", () => {
    const pom = pomWith(
      "<parent><groupId>p</groupId><artifactId>p</artifactId><version>1</version></parent><dependencies><dependency><groupId>g</groupId><artifactId>a</artifactId></dependency></dependencies>",
    );

    assert.equal(answer(read({ "pom.xml": pom }), "g:a").presence, "present");
    assert.equal(answer(read({ "pom.xml": pom }), "g:a@1.0.0").presence, "unknown");
  });

  it("cannot tell about a Gradle build whose dependencies it did not recognize", () =>
    assert.equal(
      answer(read({ "build.gradle": 'dependencies { developmentOnly "g:a:1.0" }' }), "g:a").presence,
      "unknown",
    ));

  it("counts a package.json without a name when it has dependencies", () => {
    const files = under("tools", { "package.json": JSON.stringify({ dependencies: { a: "1.0.0" } }) });

    assert.equal(answer(read(files), "a").presence, "present");
  });

  it("follows the lockfile when a declared dependency is not in it", () => {
    const x = answer(read({ ...noLock, "package-lock.json": npmLock({ "": { name: "r" } }) }), "a");

    assert.equal(x.presence, "absent");
    assert.deepEqual(why(x), [["package.json", "declared-not-locked"]]);
  });

  it("reports a go.mod that lists only direct modules", () => {
    const files = { "go.mod": "module example.invalid/m\ngo 1.16\nrequire example.invalid/a v1.0.0\n" };

    assert.deepEqual(why(answer(read(files), "zzz")), [["go.mod", "partial-lockfile"]]);
    assert.equal(answer(read(files), "example.invalid/a@1.0.0").presence, "present");
  });

  it("reports a submodule", () => {
    const files = { ...npmA, ".gitmodules": '[submodule "x"]\n\tpath = libs/x\n\turl = https://example.invalid/x\n' };

    assert.deepEqual(why(answer(read(files), "zzz")), [["libs/x", "submodule"]]);
  });

  it("says absent when everything was read", () => {
    const x = answer(read(npmA), "zzz");

    assert.equal(x.presence, "absent");
    assert.deepEqual(x.unread, []);
  });
});

describe("the command that would fill the gap", () => {
  const manifest = (extra: object = {}) => JSON.stringify({ name: "r", dependencies: { a: "^1.0.0" }, ...extra });
  const cases: [string, Record<string, string>, string | null][] = [
    ["npm", { "package.json": manifest() }, "npm install --package-lock-only"],
    ["pnpm", { "package.json": manifest({ packageManager: "pnpm@9.0.0" }) }, "pnpm install --lockfile-only"],
    [
      "yarn berry",
      { "package.json": manifest({ packageManager: "yarn@4.1.0" }) },
      "yarn install --mode=update-lockfile",
    ],
    ["yarn v1", { "package.json": manifest({ packageManager: "yarn@1.22.0" }) }, "yarn install --ignore-scripts"],
    ["a directory", under("app", { "package.json": manifest() }), "cd app && npm install --package-lock-only"],
    [
      "a directory the shell would interpret",
      under("a $(id)'b", { "package.json": manifest() }),
      "cd 'a $(id)'\\''b' && npm install --package-lock-only",
    ],
    ["Cargo", { "Cargo.toml": '[package]\nname = "c"\n[dependencies]\na = "1"\n' }, "cargo generate-lockfile"],
    ["uv", { "pyproject.toml": '[project]\nname = "p"\ndependencies = ["a>=1"]\n' }, "uv lock"],
    [
      "Poetry",
      { "pyproject.toml": '[tool.poetry]\nname = "p"\n[tool.poetry.dependencies]\na = "^1"\n' },
      "poetry lock",
    ],
    ["Maven", { "pom.xml": pomWith("") }, "mvn dependency:tree"],
    ["Go 1.16", { "go.mod": "module example.invalid/m\ngo 1.16\n" }, "go list -m all"],
    ["Bundler", { "Gemfile.lock": "GEM\n" }, "bundle list"],
    ["a submodule", { ".gitmodules": '[submodule "x"]\n\tpath = libs/x\n' }, "git submodule update --init libs/x"],
    ["a broken file", { "package.json": "{" }, null],
  ];
  for (const [label, files, command] of cases)
    it(`suggests one for ${label}`, () => assert.equal(answer(read(files), "zzz").unread[0]?.run, command));

  it("points at the workspace root, not at the member", () => {
    const files = {
      "package.json": JSON.stringify({ name: "root", workspaces: ["app"], packageManager: "pnpm@9.0.0" }),
      ...under("app", { "package.json": manifest() }),
    };

    assert.equal(answer(read(files), "zzz").unread[0]?.run, "pnpm install --lockfile-only");
  });

  it("points at the root pom, not at the module", () => {
    const module =
      "<dependencies><dependency><groupId>g</groupId><artifactId>a</artifactId></dependency></dependencies>";
    const files = { "pom.xml": pomWith(""), "sub/pom.xml": pomWith(module).replace(">m<", ">sub<") };

    assert.deepEqual([...new Set(answer(read(files), "zzz").unread.map((u) => u.run))], ["mvn dependency:tree"]);
  });

  it("suggests refreshing a lockfile that misses a declared dependency", () => {
    const files = { "package.json": manifest(), "package-lock.json": npmLock({ "": { name: "r" } }) };

    assert.equal(answer(read(files), "a").unread[0]?.run, "npm install --package-lock-only");
  });
});

const out = (x: Answer) => x.outside.map((o) => [o.version, o.path]);
const example = (version: string) => ({
  "examples/app/package.json": JSON.stringify({ name: "ex", dependencies: { a: version } }),
  "examples/app/package-lock.json": npmLock({
    "": { name: "ex", dependencies: { a: version } },
    "node_modules/a": { version },
  }),
});
const empty = { "package.json": JSON.stringify({ name: "r" }), "package-lock.json": npmLock({ "": { name: "r" } }) };

describe("outside the product", () => {
  it("reports a package found only under examples/", () => {
    const x = answer(read({ ...empty, ...example("1.0.0") }), "a");

    assert.equal(x.presence, "outside");
    assert.deepEqual(x.ecosystems, []);
    assert.deepEqual(out(x), [["1.0.0", "examples/app/package-lock.json"]]);
  });

  it("lists a different version outside the product as well", () => {
    const a = read({ ...npmA, ...example("2.0.0") });

    assert.equal(answer(a, "a").presence, "present");
    assert.deepEqual(versions(answer(a, "a")), ["1.0.0"]);
    assert.deepEqual(out(answer(a, "a")), [["2.0.0", "examples/app/package-lock.json"]]);
    assert.equal(answer(a, "a@2.0.0").presence, "outside");
    assert.deepEqual(out(answer(a, "a@1.0.0")), []);
  });

  it("says outside even when something else could not be read", () => {
    const x = answer(read({ ...empty, ...example("1.0.0"), "Gemfile.lock": "GEM\n" }), "a");

    assert.equal(x.presence, "outside");
    assert.equal(x.unread.length, 1);
  });

  it("separates examples that share the root lockfile (pnpm)", () => {
    const x = answer(
      read({
        "package.json": JSON.stringify({ name: "r" }),
        "examples/app/package.json": JSON.stringify({ name: "ex", dependencies: { a: "1.0.0" } }),
        "pnpm-lock.yaml":
          "lockfileVersion: '9.0'\nimporters:\n  .: {}\n  examples/app:\n    dependencies:\n      a:\n        specifier: 1.0.0\n        version: 1.0.0\npackages:\n  a@1.0.0:\n    resolution: {integrity: x}\nsnapshots:\n  a@1.0.0: {}\n",
      }),
      "a",
    );

    assert.equal(x.presence, "outside");
    assert.deepEqual(out(x), [["1.0.0", "pnpm-lock.yaml (examples/app)"]]);
  });

  it("separates examples that share the root lockfile (Cargo)", () => {
    const x = answer(
      read({
        "Cargo.toml": '[workspace]\nmembers = ["examples/ex"]\n',
        "examples/ex/Cargo.toml": '[package]\nname = "ex"\n[dependencies]\na = "1"\n',
        "Cargo.lock": cargoLock("ex", ["a"], crate("a", "1.0.0")),
      }),
      "a",
    );

    assert.deepEqual([x.presence, ...out(x)], ["outside", ["1.0.0", "Cargo.lock (examples/ex)"]]);
  });

  it("reads a manifest outside the product that has no lockfile", () => {
    const a = read({ ...empty, "tests/x/package.json": JSON.stringify({ dependencies: { a: "^1.0.0" } }) });
    const x = answer(a, "a");

    assert.equal(x.presence, "outside");
    assert.deepEqual(
      x.outside.map((o) => [o.version, o.spec, o.path]),
      [[null, "^1.0.0", "tests/x/package.json"]],
    );
    assert.equal(answer(a, "zzz").presence, "absent");
  });

  it("does not let a broken fixture change the answer for the product", () => {
    const x = answer(read({ ...npmA, "fixtures/x/package-lock.json": "{" }), "zzz");

    assert.equal(x.presence, "absent");
    assert.deepEqual(why(x), [["fixtures/x/package-lock.json", "broken"]]);
  });

  it("does not mistake a fixture's name for an internal package", () => {
    const x = answer(read({ ...npmA, "fixtures/a/package.json": JSON.stringify({ name: "a" }) }), "a");

    assert.equal(x.presence, "present");
    assert.deepEqual(out(x), []);
  });

  it("lists a place once even when its lockfile holds the version twice", () => {
    const lock = npmLock({
      "": { name: "ex" },
      "node_modules/a": { version: "1.0.0" },
      "node_modules/b/node_modules/a": { version: "1.0.0" },
    });

    assert.equal(answer(read({ ...empty, "examples/app/package-lock.json": lock }), "a").outside.length, 1);
  });

  it("ignores a committed node_modules", () => {
    const files = {
      ...npmA,
      "node_modules/z/package.json": JSON.stringify({ name: "z", dependencies: { y: "1.0.0" } }),
    };

    assert.equal(answer(read(files), "y").presence, "absent");
  });
});

describe("toHits", () => {
  it("gives the screens one hit per package and version, with its scope", () => {
    const a = read(twoVersions);

    assert.deepEqual(
      toHits(answer(a, "a"), a).map((h) => [h.pkg.id, h.version, h.scope, h.locked]),
      [
        ["npm:r", "2.0.0", "prod", true],
        ["npm:r", "1.0.0", "prod", true],
      ],
    );
  });
});
