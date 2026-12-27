// The SBOM and `find` must not disagree about the same package.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Analysis } from "../src/generic.mts";
import { toCycloneDX } from "../src/sbom-export.mts";
import { sbomModel } from "../src/sbom-model.mts";
import { answer } from "../web/src/answer.js";
import { analyzeEvery as analyze, npmLock, repo } from "./helpers.mts";

const tool = { name: "isaribi", version: "0" };
const read = (files: Record<string, string>) => analyze(repo(files), { source: "worktree" });
const ECO: Record<string, string> = { npm: "npm", cargo: "crates.io", golang: "Go", maven: "Maven", pypi: "PyPI" };
const crate = (name: string, deps: string[] = []) =>
  `[[package]]\nname = "${name}"\nversion = "1.0.0"\nsource = "registry+x"\ndependencies = ${JSON.stringify(deps)}\n`;
const npm = (dir: string, section: string, extra: Record<string, object> = {}) => ({
  [`${dir}package.json`]: JSON.stringify({ name: `r${dir.length}`, [section]: { semver: "1.0.0" } }),
  [`${dir}package-lock.json`]: npmLock({
    "": { name: `r${dir.length}`, [section]: { semver: "1.0.0" } },
    "node_modules/semver": { version: "1.0.0" },
    ...extra,
  }),
});
const samples: Record<string, Analysis> = {
  "a renamed crate": read({
    "Cargo.toml":
      '[workspace]\nmembers = ["m"]\n[workspace.dependencies]\ncriterion = { package = "codspeed", version = "1" }\n',
    "m/Cargo.toml": '[package]\nname = "m"\n[dev-dependencies]\ncriterion = { workspace = true }\n',
    "Cargo.lock": `version = 4\n${crate("codspeed", ["approx"])}${crate("approx")}[[package]]\nname = "m"\nversion = "0.1.0"\ndependencies = ["codspeed"]\n`,
  }),
  Go: read({ "go.mod": "module example.invalid/m\ngo 1.22\nrequire example.invalid/A v1.0.0\n" }),
  "two lockfiles that disagree": read({ ...npm("", "dependencies"), ...npm("tool/", "devDependencies") }),
  "a package no path reaches": read(npm("", "devDependencies", { "node_modules/z": { version: "1.0.0" } })),
  Maven: read({
    "pom.xml":
      "<project><groupId>x</groupId><artifactId>m</artifactId><version>1</version><dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13</version><scope>test</scope></dependency></dependencies></project>",
  }),
  "a package without a lockfile": read({
    "package.json": JSON.stringify({ name: "r", dependencies: { a: "1.0.0" }, devDependencies: { b: "npm:c@2.0.0" } }),
  }),
};
type Component = ReturnType<typeof toCycloneDX>["components"][number];
const external = (a: Analysis) => toCycloneDX(sbomModel(a), tool).components.filter((c: Component) => c.purl);
const scopeOf = (c: Component) => {
  const unknown = c.properties?.some((p) => p.name === "isaribi:scope" && p.value === "unknown");
  if (unknown) return "scope" in c && c.scope ? "contradiction" : "unknown";
  return { required: "prod", excluded: "dev" }[c.scope as string];
};

describe("SBOM", () => {
  for (const [label, a] of Object.entries(samples))
    it(`agrees with find on every component (${label})`, () => {
      const components = external(a);

      assert.ok(components.length > 0);
      for (const c of components) {
        const eco = ECO[c.purl?.match(/^pkg:([a-z]+)/)?.[1] ?? ""];
        const x = answer(a, `${"group" in c && c.group ? `${c.group}:` : ""}${c.name}@${c.version}`).ecosystems.find(
          (e) => e.eco === eco,
        );
        assert.equal(scopeOf(c), x?.scope, c.purl);
      }
    });

  it("writes an unlocked alias under its real name", () =>
    assert.deepEqual(
      external(samples["a package without a lockfile"]).map((c: Component) => c.purl),
      ["pkg:npm/a@1.0.0", "pkg:npm/c@2.0.0"],
    ));

  it("includes a locked package no path reaches", () =>
    assert.ok(external(samples["a package no path reaches"]).some((c: Component) => c.name === "z")));

  it("gives every component its own bom-ref, and refers only to components that exist", () => {
    for (const a of Object.values(samples)) {
      const bom = toCycloneDX(sbomModel(a), tool);
      const refs = [bom.metadata.component["bom-ref"], ...bom.components.map((c: Component) => c["bom-ref"])];

      assert.equal(new Set(refs).size, refs.length);
      for (const d of bom.dependencies) for (const r of [d.ref, ...d.dependsOn]) assert.ok(refs.includes(r), r);
    }
  });
});
