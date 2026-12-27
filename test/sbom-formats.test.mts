// Both formats against their official schemas, and against each other.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { notInSbom } from "../src/answer-text.mts";
import { analyze } from "../src/generic.mts";
import { toCycloneDX } from "../src/sbom-export.mts";
import { sbomModel } from "../src/sbom-model.mts";
import { toSpdx } from "../src/sbom-spdx.mts";
import { npmLock, repo } from "./helpers.mts";

const require = createRequire(import.meta.url);
const Ajv = require("ajv").default;
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: true });
require("ajv-formats").default(ajv);
// Formats of JSON Schema that ajv-formats leaves out
ajv.addFormat("iri-reference", /^\S*$/);
ajv.addFormat("idn-email", /@/);
const schema = (f: string) =>
  JSON.parse(readFileSync(new URL(`fixtures/schema/${f}.schema.json`, import.meta.url), "utf8"));
for (const f of ["spdx", "jsf-0.82", "cryptography-defs"]) ajv.addSchema(schema(f));
const cdxValid = ajv.compile(schema("bom-1.7"));
const spdxValid = ajv.compile(schema("spdx-2.3"));

const tool = { name: "isaribi", version: "1.2.3" };
type Files = Record<string, string>;
const hash = (byte: string) => `sha512-${Buffer.from(byte.repeat(64), "hex").toString("base64")}`;
const root = { name: "shop", dependencies: { "@s/a": "1.0.0", odd: "1.0.0" }, devDependencies: { t: "1.0.0" } };
const npm: Files = {
  "package.json": JSON.stringify(root),
  "package-lock.json": npmLock({
    "": root,
    "node_modules/@s/a": {
      version: "1.0.0",
      license: "(MIT OR Apache-2.0)",
      integrity: hash("ab"),
      resolved: "https://registry.npmjs.org/@s/a/-/a-1.0.0.tgz",
      dependencies: { b: "1.0.0" },
    },
    "node_modules/b": { version: "1.0.0", license: "MIT", integrity: hash("cd") },
    "node_modules/odd": { version: "1.0.0", license: "SEE LICENSE IN x" },
    "node_modules/t": { version: "1.0.0", dev: true },
  }),
};
const cargo: Files = {
  "Cargo.toml": '[package]\nname = "m"\nversion = "0.1.0"\n[dependencies]\nserde = "1"\n',
  "Cargo.lock": `version = 4\n[[package]]\nname = "m"\nversion = "0.1.0"\ndependencies = ["serde"]\n[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+x"\nchecksum = "${"ef".repeat(32)}"\n`,
};
const maven: Files = {
  "pom.xml":
    "<project><parent><groupId>p</groupId><artifactId>p</artifactId><version>1</version></parent><artifactId>m</artifactId><dependencies><dependency><groupId>g</groupId><artifactId>z</artifactId></dependency><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13</version><scope>test</scope></dependency></dependencies></project>",
};
const model = (files: Files, o = {}) => sbomModel(analyze(repo(files), { source: "head" }), o);
const samples = {
  npm: model(npm),
  Cargo: model(cargo),
  Maven: model(maven),
  mixed: model(
    {
      ...npm,
      ...cargo,
      ...maven,
      "go.mod": "module m\nrequire x.y/z v1.0.0\n",
      "examples/e/package-lock.json": npm["package-lock.json"],
    },
    { author: "Example é" },
  ),
  empty: model({ "notes.txt": "" }),
};
type Bom = ReturnType<typeof toCycloneDX>;
type Doc = ReturnType<typeof toSpdx>;
const property = (x: { properties?: { name: string; value: string }[] }, name: string) =>
  x.properties?.filter((p) => p.name === name).map((p) => p.value);
const part = (bom: Bom, name: string) => {
  const c = bom.components.find((x) => x.name === name);
  assert.ok(c, name);
  return c;
};
const pkg = (doc: Doc, name: string) => {
  const p = doc.packages.find((x) => x.name === name);
  assert.ok(p, name);
  return p;
};

for (const [label, m] of Object.entries(samples))
  describe(`the SBOM of a repository: ${label}`, () => {
    const bom = JSON.parse(JSON.stringify(toCycloneDX(m, tool)));
    const doc = JSON.parse(JSON.stringify(toSpdx(m, tool)));
    it("fits the CycloneDX 1.7 schema", () => assert.ok(cdxValid(bom), JSON.stringify(cdxValid.errors?.slice(0, 3))));
    it("fits the SPDX 2.3 schema", () => assert.ok(spdxValid(doc), JSON.stringify(spdxValid.errors?.slice(0, 3))));
    it("is in English", () => {
      for (const x of [bom, doc])
        assert.equal(
          JSON.stringify(x)
            .replaceAll("Example é", "")
            .match(/[^\x20-\x7e]/)?.[0],
          undefined,
        );
    });
    it("has the same packages in both formats", () => {
      const cdx = bom.components.map((c: Bom["components"][number]) => [c.purl, c.version, c.hashes?.[0].content]);
      const spdx = doc.packages
        .slice(1) // the repository itself
        .map((p: Doc["packages"][number]) => [
          p.externalRefs?.[0].referenceLocator,
          p.versionInfo,
          p.checksums?.[0].checksumValue,
        ]);
      assert.deepEqual(spdx, cdx);
    });
    it("refers only to what exists, once", () => {
      const refs = [bom.metadata.component, ...bom.components].map((c) => c["bom-ref"]);
      assert.equal(new Set(refs).size, refs.length);
      for (const d of bom.dependencies) for (const r of [d.ref, ...d.dependsOn]) assert.ok(refs.includes(r), r);
      const ids = doc.packages.map((p: { SPDXID: string }) => p.SPDXID);
      assert.equal(new Set(ids).size, ids.length);
      for (const id of ids) assert.match(id, /^SPDXRef-[A-Za-z0-9.-]+$/);
      for (const r of doc.relationships)
        for (const id of [r.spdxElementId, r.relatedSpdxElement])
          assert.ok(["SPDXRef-DOCUMENT", ...ids].includes(id), id);
    });
  });

describe("CycloneDX", () => {
  const bom = toCycloneDX(samples.npm, tool);
  it("has the license, the hash and the address of the lockfile", () => {
    const a = part(bom, "@s/a");
    assert.deepEqual(a.licenses, [{ expression: "(MIT OR Apache-2.0)" }]);
    assert.deepEqual(a.hashes, [{ alg: "SHA-512", content: "ab".repeat(64) }]);
    assert.deepEqual(a.externalReferences, [
      { type: "distribution", url: "https://registry.npmjs.org/@s/a/-/a-1.0.0.tgz" },
    ]);
    assert.deepEqual(part(bom, "b").licenses, [{ license: { id: "MIT" } }]);
    assert.deepEqual(part(bom, "odd").licenses, [{ license: { name: "SEE LICENSE IN x" } }]);
  });
  it("says what is unknown", () => {
    const t = part(bom, "t");
    assert.deepEqual([property(t, "isaribi:license"), property(t, "isaribi:hash")], [["unknown"], ["unknown"]]);
    assert.deepEqual(property(part(bom, "b"), "isaribi:license") ?? [], []);
    assert.deepEqual(property(part(toCycloneDX(samples.Maven, tool), "z"), "isaribi:version"), ["unknown"]);
    for (const name of ["version", "license", "hash"])
      assert.deepEqual(property(part(bom, "shop"), `isaribi:${name}`), ["unknown"], name);
    assert.deepEqual(property(bom.metadata, "isaribi:author"), ["unknown"]);
    assert.equal(property(bom.metadata, "isaribi:producer")?.length, 1);
  });
  it("says who made it, when in the life of the software, and with which tool", () => {
    const { metadata } = toCycloneDX(samples.mixed, tool);
    assert.deepEqual(metadata.authors, [{ name: "Example é" }]);
    assert.deepEqual(metadata.lifecycles, [{ phase: "pre-build" }]);
    assert.deepEqual(metadata.tools.components, [{ type: "application", ...tool }]);
  });
  it("says whether everything could be read", () => {
    assert.equal(bom.compositions[0].aggregate, "complete");
    const mixed = toCycloneDX(samples.mixed, tool);
    assert.equal(mixed.compositions[0].aggregate, "incomplete");
    assert.ok(property(mixed.metadata, "isaribi:notRead")?.some((v) => v.startsWith("go.mod: ")));
    assert.ok(property(mixed.metadata, "isaribi:outside")?.some((v) => v.startsWith("examples/e/package-lock.json: ")));
    assert.equal(toCycloneDX(samples.empty, tool).compositions[0].aggregate, "unknown");
  });
  it("leads from the repository to its packages", () => {
    const top = bom.dependencies.find((d) => d.ref === bom.metadata.component["bom-ref"]);
    assert.deepEqual(top?.dependsOn, [part(bom, "shop")["bom-ref"]]);
  });
});

describe("SPDX", () => {
  const doc = toSpdx(samples.npm, tool);
  it("has the license, the hash and the address of the lockfile", () => {
    const a = pkg(doc, "@s/a");
    assert.equal(a.licenseDeclared, "(MIT OR Apache-2.0)");
    assert.deepEqual(a.checksums, [{ algorithm: "SHA512", checksumValue: "ab".repeat(64) }]);
    assert.equal(a.downloadLocation, "https://registry.npmjs.org/@s/a/-/a-1.0.0.tgz");
  });
  it("gives a license that is not in the SPDX list a name of its own", () => {
    const id = pkg(doc, "odd").licenseDeclared;
    assert.match(id, /^LicenseRef-/);
    assert.deepEqual(
      doc.hasExtractedLicensingInfos.map((x) => [x.licenseId, x.extractedText]),
      [[id, "SEE LICENSE IN x"]],
    );
  });
  it("says what is unknown", () => {
    const t = pkg(doc, "t");
    assert.deepEqual(
      [t.licenseDeclared, t.downloadLocation, t.supplier],
      ["NOASSERTION", "NOASSERTION", "NOASSERTION"],
    );
    assert.match(toSpdx(samples.mixed, tool).comment, /go\.mod/);
  });
  it("tells development dependencies apart", () => {
    const [shop, a, t] = ["shop", "@s/a", "t"].map((n) => doc.packages.findLast((p) => p.name === n)?.SPDXID);
    const has = (from: unknown, type: string, to: unknown) =>
      doc.relationships.some(
        (r) => r.spdxElementId === from && r.relationshipType === type && r.relatedSpdxElement === to,
      );
    assert.ok(has(shop, "DEPENDS_ON", a));
    assert.ok(has(t, "DEV_DEPENDENCY_OF", shop) && !has(shop, "DEPENDS_ON", t));
  });
  it("names the author and the tool", () =>
    assert.deepEqual(toSpdx(samples.mixed, tool).creationInfo.creators, [
      "Organization: Example é",
      "Tool: isaribi-1.2.3",
    ]));
});

describe("the SBOM of a release", () => {
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const r = repo(npm);
  git(r, "remote", "add", "origin", "https://example.invalid/shop.git");
  git(r, "-c", "tag.gpgsign=false", "tag", "v1");
  const fixed = (x: object) =>
    JSON.stringify(x)
      .replace(/"(timestamp|created)":"[^"]*"/g, "")
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "");

  it("names the tag and the commit", () => {
    const { component, properties } = toCycloneDX(sbomModel(analyze(r, { ref: "v1" })), tool).metadata;
    assert.deepEqual([component.name, component.version], ["shop", "v1"]);
    assert.deepEqual(property({ properties }, "isaribi:commit"), [git(r, "rev-parse", "HEAD")]);
    assert.deepEqual(property({ properties }, "isaribi:ref"), ["v1"]);
  });
  it("uses the commit as the version when there is no tag", () => {
    const commit = git(r, "rev-parse", "HEAD");
    for (const ref of ["HEAD", commit.slice(0, 9), git(r, "branch", "--show-current")])
      assert.equal(sbomModel(analyze(r, { ref })).version, commit, ref);
  });
  it("says that files on disk were not committed", () => {
    const w = repo({ ...npm, "x/package.json": "{}" });
    git(w, "rm", "-q", "x/package.json");
    const m = toCycloneDX(sbomModel(analyze(w, { source: "worktree" })), tool).metadata;
    assert.deepEqual(property(m, "isaribi:uncommittedChanges"), ["true"]);
    assert.match(m.component.version ?? "", /\+uncommitted$/);
  });
  it("is the same from another clone", () => {
    const other = `${repo({ "x.txt": "" })}/elsewhere`;
    git(r, "clone", "-q", r, other);
    git(other, "remote", "set-url", "origin", "https://example.invalid/shop.git");
    for (const f of [toCycloneDX, toSpdx])
      assert.equal(
        fixed(f(sbomModel(analyze(other, { ref: "v1" })), tool)),
        fixed(f(sbomModel(analyze(r, { ref: "v1" })), tool)),
      );
  });
});

it("writes either format from the command line", () => {
  const CLI = fileURLToPath(new URL("../src/cli.mts", import.meta.url));
  const cwd = repo(npm);
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, "sbom", ...args], { cwd, encoding: "utf8" });
  assert.equal(JSON.parse(run().stdout).specVersion, "1.7");
  assert.match(run().stderr, /--author/);
  const spdx = run("--format", "spdx", "--author", "Example");
  assert.equal(JSON.parse(spdx.stdout).spdxVersion, "SPDX-2.3");
  assert.doesNotMatch(spdx.stderr, /--author/);
  assert.equal(run("--format", "xml").status, 2);
});

it("stops quietly when the reader of its output has seen enough", { skip: process.platform === "win32" }, () => {
  const CLI = fileURLToPath(new URL("../src/cli.mts", import.meta.url));
  const many = Object.fromEntries(
    Array.from({ length: 3000 }, (_, i) => [`node_modules/p${i}`, { version: "1.0.0", license: "MIT" }]),
  );
  const cwd = repo({ "package.json": "{}", "package-lock.json": npmLock({ "": {}, ...many }) });
  const r = spawnSync("sh", ["-c", '"$0" "$1" sbom --author x | head -1', process.execPath, CLI], {
    cwd,
    encoding: "utf8",
  });
  assert.deepEqual([r.stdout, r.stderr], ["{\n", ""]);
});

describe("what is declared but not in the SBOM", () => {
  const gaps = (files: Files) => {
    const a = analyze(repo(files), { source: "worktree" });
    const bom = toCycloneDX(sbomModel(a), tool);
    return [
      bom.compositions[0].aggregate,
      property(bom.metadata, "isaribi:notRead") ?? [],
      notInSbom(a) ?? "",
    ] as const;
  };
  it("names a dependency that the lockfile does not have yet", () => {
    const old = { name: "r", dependencies: { a: "1.0.0" } };
    const [aggregate, notRead, text] = gaps({
      "package.json": JSON.stringify({ ...old, dependencies: { a: "1.0.0", b: "2.0.0" } }),
      "package-lock.json": npmLock({ "": old, "node_modules/a": { version: "1.0.0" } }),
    });
    assert.deepEqual([aggregate, notRead], ["incomplete", ["package.json: declared-not-locked (b)"]]);
    assert.match(text, /package\.json: .*lockfile.*: b/);
  });
  it("names a peer dependency without an exact version, when there is no lockfile", () => {
    const [aggregate, notRead, text] = gaps({
      "package.json": JSON.stringify({ name: "r", peerDependencies: { react: "^18.0.0" } }),
    });
    assert.deepEqual([aggregate, notRead], ["incomplete", ["package.json: no-exact-version (react)"]]);
    assert.match(text, /package\.json: .*exact version.*: react/);
  });
  it("does not count a package of the repository itself, or an optional peer that is not installed", () => {
    const one = { name: "one", dependencies: { two: "*" }, peerDependencies: { x: "*" } };
    const top = { name: "r", workspaces: ["one", "two"] };
    const [aggregate] = gaps({
      "package.json": JSON.stringify(top),
      "one/package.json": JSON.stringify(one),
      "two/package.json": JSON.stringify({ name: "two" }),
      "package-lock.json": npmLock({
        "": top,
        one,
        two: { name: "two" },
        "node_modules/one": { resolved: "one", link: true },
        "node_modules/two": { resolved: "two", link: true },
      }),
    });
    assert.equal(aggregate, "complete");
  });
});

describe("SPDX ids and licenses that need care", () => {
  const with1 = (name: string, more: object) =>
    toSpdx(
      model({
        "package.json": JSON.stringify({ name, dependencies: { a: "1.0.0", b: "1.0.0" } }),
        "package-lock.json": npmLock({
          "": { name, dependencies: { a: "1.0.0", b: "1.0.0" } },
          "node_modules/a": { version: "1.0.0", ...more },
          "node_modules/b": { version: "1.0.0", license: "own" },
        }),
      }),
      tool,
    );
  it("defines every LicenseRef that a lockfile uses, once", () => {
    const doc = with1("r", { license: "MIT OR LicenseRef-isaribi-1" });
    assert.equal(pkg(doc, "a").licenseDeclared, "MIT OR LicenseRef-isaribi-1");
    const ids = doc.hasExtractedLicensingInfos.map((x) => x.licenseId);
    assert.equal(new Set(ids).size, 2);
    assert.ok(ids.includes("LicenseRef-isaribi-1"));
    assert.notEqual(pkg(doc, "b").licenseDeclared, "LicenseRef-isaribi-1");
  });
  it("keeps the id of the document for the document", () =>
    assert.ok(!with1("DOCUMENT", {}).packages.some((p) => p.SPDXID === "SPDXRef-DOCUMENT")));
  it("writes a Git address the way SPDX does, with the commit after @", () => {
    const commit = "ab".repeat(20);
    const doc = with1("r", { resolved: `git+ssh://git@host.invalid/a.git#${commit}` });
    assert.equal(pkg(doc, "a").downloadLocation, `git+ssh://host.invalid/a.git@${commit}`);
  });
});

it("says so when one version comes from more than one source", () => {
  const top = { name: "r", dependencies: { a: "1.0.0" } };
  const m = model({
    "package.json": JSON.stringify(top),
    "package-lock.json": npmLock({
      "": top,
      "node_modules/a": { version: "1.0.0", resolved: "git+ssh://git@host.invalid/a.git#abc" },
      "node_modules/b/node_modules/a": { version: "1.0.0", integrity: hash("ab") },
    }),
  });
  const a = part(toCycloneDX(m, tool), "a");
  assert.deepEqual([a.hashes, property(a, "isaribi:severalSources")], [undefined, ["true"]]);
  assert.match(pkg(toSpdx(m, tool), "a").comment ?? "", /more than one source/);
});
