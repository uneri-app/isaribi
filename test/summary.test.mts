import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/generic.mts";
import { answer } from "../web/src/answer.js";
import { summarize } from "../web/src/summary.js";
import { npmLock, repo } from "./helpers.mts";

type Files = Record<string, string>;
const npm = (root: object, packages: Record<string, object>): Files => ({
  "package.json": JSON.stringify({ name: "r", ...root }),
  "package-lock.json": npmLock({ "": { name: "r", ...root }, ...packages }),
});
const a = npm({ dependencies: { a: "1.0.0" } }, { "node_modules/a": { version: "1.0.0" } });
const dev = npm({ devDependencies: { a: "1.0.0" } }, { "node_modules/a": { version: "1.0.0", dev: true } });
const noList = { "package.json": '{"name":"r","dependencies":{"w":"1.0.0"},"devDependencies":{"a":"1.0.0"}}' };
const loose = { "package.json": '{"name":"r","dependencies":{"a":"^1.0.0"}}' };
const see = (files: Files, q: string) => summarize(answer(analyze(repo(files), { source: "worktree" }), q));

describe("summarize", () => {
  const cases: [string, Files, string, string, boolean][] = [
    ["found", a, "a", "yesProd", false],
    ["found, for development only", dev, "a", "yesDev", false],
    [
      "found for development, and a list of the product not read",
      { ...dev, "Gemfile.lock": "" },
      "a",
      "yesDevUnsure",
      true,
    ],
    [
      "found for development, and only a list in examples not read",
      { ...dev, "examples/x/Gemfile.lock": "" },
      "a",
      "yesDev",
      false,
    ],
    ["found for production, and a list not read", { ...a, "Gemfile.lock": "" }, "a", "yesProd", false],
    ["found, and not known what for", noList, "a", "yesUnknown", false],
    ["found outside the product", { "examples/x/package-lock.json": a["package-lock.json"] }, "a", "outside", false],
    [
      "outside, and declared in the product",
      { ...loose, "examples/x/package-lock.json": a["package-lock.json"].replaceAll('"1.0.0"', '"1.2.3"') },
      "a@1.2.3",
      "outsideUnsure",
      true,
    ],
    [
      "outside, and the product could not be read",
      { "Gemfile.lock": "", "examples/x/package-lock.json": a["package-lock.json"] },
      "a",
      "outsideUnsure",
      true,
    ],
    ["the repository's own", a, "r", "own", false],
    ["not found", a, "zzz", "no", false],
    ["no list to look in", { "Gemfile.lock": "" }, "rails", "unknown", true],
    ["declared, exact version not recorded", loose, "a@1.2.3", "declared", true],
    ["a question that cannot be answered", a, "a@^1", "error", false],
  ];
  for (const [label, files, q, state, openNotes] of cases)
    it(`${label}: ${state}`, () => {
      const s = see(files, q);
      assert.deepEqual([s.state, s.openNotes], [state, openNotes]);
    });

  it("keeps the use of each version", () => {
    const files = npm(
      { dependencies: { a: "2.0.0" }, devDependencies: { b: "1.0.0" } },
      {
        "node_modules/a": { version: "2.0.0" },
        "node_modules/b": { version: "1.0.0", dependencies: { a: "1.0.0" } },
        "node_modules/b/node_modules/a": { version: "1.0.0" },
      },
    );
    const s = see(files, "a");
    assert.equal(s.uses[0].scope, "prod");
    assert.deepEqual(
      s.uses[0].versions.map((v) => [v.version, v.scope]),
      [
        ["2.0.0", "prod"],
        ["1.0.0", "dev"],
      ],
    );
    assert.equal(s.paths, 2);
  });
  it("puts a production version before the newer ones for development", () => {
    const dev = Object.fromEntries([2, 3, 4, 5, 6].map((n) => [`d${n}`, "1.0.0"]));
    const files = npm(
      { dependencies: { a: "1.0.0" }, devDependencies: dev },
      Object.assign(
        { "node_modules/a": { version: "1.0.0" } },
        ...[2, 3, 4, 5, 6].map((n) => ({
          [`node_modules/d${n}`]: { version: "1.0.0", dependencies: { a: `${n}.0.0` } },
          [`node_modules/d${n}/node_modules/a`]: { version: `${n}.0.0` },
        })),
      ),
    );
    assert.deepEqual(
      see(files, "a").uses[0].versions.map((v) => v.version),
      ["1.0.0", "6.0.0", "5.0.0", "4.0.0", "3.0.0", "2.0.0"],
    );
  });
  it("keeps npm and crates.io apart", () => {
    const cargo = {
      "Cargo.toml": '[package]\nname = "c"\n[dev-dependencies]\na = "1"\n',
      "Cargo.lock":
        'version = 4\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n[[package]]\nname = "c"\nversion = "0.1.0"\ndependencies = ["a"]\n',
    };
    assert.deepEqual(
      see({ ...a, ...cargo }, "a").uses.map((u) => [u.eco, u.scope]),
      [
        ["crates.io", "dev"],
        ["npm", "prod"],
      ],
    );
  });
});
