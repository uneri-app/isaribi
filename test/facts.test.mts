// What a lockfile says about a package besides its version: license, hash, where it is downloaded from.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze, bare } from "../src/generic.mts";
import { npmLock, repo } from "./helpers.mts";

const facts = (files: Record<string, string>) =>
  Object.fromEntries(Object.entries(analyze(repo(files), { source: "worktree" }).facts).map(([k, v]) => [bare(k), v]));
const root = { name: "r", dependencies: { a: "1.0.0" } };
const npm = (a: object) => ({
  "package.json": JSON.stringify(root),
  "package-lock.json": npmLock({ "": root, "node_modules/a": { version: "1.0.0", ...a } }),
});
const b64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");
const sha512 = "ab".repeat(64);
const sha1 = "cd".repeat(20);
const url = "https://registry.npmjs.org/a/-/a-1.0.0.tgz";

describe("the facts in package-lock.json", () => {
  it("keeps the license, the hash in hex and the address", () =>
    assert.deepEqual(facts(npm({ license: "MIT", integrity: `sha512-${b64(sha512)}`, resolved: url }))["a@1.0.0"], {
      license: "MIT",
      hash: { alg: "SHA-512", hex: sha512 },
      url,
    }));
  it("takes the strongest hash", () =>
    assert.deepEqual(facts(npm({ integrity: `sha1-${b64(sha1)} sha512-${b64(sha512)}` }))["a@1.0.0"].hash, {
      alg: "SHA-512",
      hex: sha512,
    }));
  it("reads the old format, which has no licenses", () => {
    const lock = {
      lockfileVersion: 1,
      dependencies: { a: { version: "1.0.0", resolved: url, integrity: `sha1-${b64(sha1)}` } },
    };
    const f = facts({ "package.json": JSON.stringify(root), "package-lock.json": JSON.stringify(lock) });
    assert.deepEqual(f["a@1.0.0"], { hash: { alg: "SHA-1", hex: sha1 }, url });
  });
  it("leaves passwords and tokens out of the address", () => {
    const at = (resolved: string) => facts(npm({ resolved }))["a@1.0.0"]?.url;
    assert.equal(at("https://u:p@host.invalid/a.tgz?token=x"), "https://host.invalid/a.tgz");
    assert.equal(at("git+ssh://git@host.invalid/a.git#abc"), "git+ssh://host.invalid/a.git#abc");
    assert.equal(at("file:../a.tgz"), undefined);
  });
  it("reads the licenses that old packages declare in other ways", () => {
    const of = (license: unknown) => facts(npm({ license }))["a@1.0.0"]?.license;
    assert.equal(of({ type: "BSD", url: "x" }), "BSD");
    assert.equal(of([{ type: "MIT" }, "Apache-2.0"]), "MIT, Apache-2.0");
    assert.equal(of(""), undefined);
  });
  it("ignores a hash that is not one", () => {
    assert.equal(facts(npm({ integrity: "sha512-!!" }))["a@1.0.0"], undefined);
    assert.equal(facts(npm({ integrity: "md5-AAAA" }))["a@1.0.0"], undefined);
  });
});

it("keeps the checksum in Cargo.lock, for crates from a registry", () => {
  const sum = "ef".repeat(32);
  const f = facts({
    "Cargo.toml": '[package]\nname = "m"\nversion = "0.1.0"\n[dependencies]\na = "1"\n',
    "Cargo.lock": `version = 4\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${sum}"\n[[package]]\nname = "m"\nversion = "0.1.0"\ndependencies = ["a"]\n`,
  });
  assert.deepEqual(f, { "a@1.0.0": { hash: { alg: "SHA-256", hex: sum } } });
});

describe("one version from two sources", () => {
  const hash = (hex: string) => `sha512-${b64(hex)}`;
  const two = (x: object, y: object) =>
    facts({
      "package.json": JSON.stringify(root),
      "package-lock.json": npmLock({
        "": root,
        "node_modules/a": { version: "1.0.0", license: "MIT", ...x },
        "node_modules/b/node_modules/a": { version: "1.0.0", license: "MIT", ...y },
      }),
    })["a@1.0.0"];
  const git = { resolved: "git+ssh://git@host.invalid/me/a.git#abc" };
  const registry = { resolved: url, integrity: hash(sha512) };
  it("does not give the hash of one to the other", () => {
    for (const [x, y] of [
      [git, registry],
      [registry, git],
      [git, { integrity: hash(sha512) }],
      [registry, { ...registry, integrity: hash("ac".repeat(64)) }],
    ])
      assert.deepEqual(two(x, y), { license: "MIT", mixed: true });
  });
  it("stays mixed when a third entry follows", () => {
    const f = facts({
      "package.json": JSON.stringify(root),
      "package-lock.json": npmLock({
        "": root,
        "node_modules/a": { version: "1.0.0", ...git },
        "node_modules/b/node_modules/a": { version: "1.0.0", ...registry },
        "node_modules/c/node_modules/a": { version: "1.0.0", ...registry },
      }),
    });
    assert.deepEqual(f["a@1.0.0"], { mixed: true });
  });
  it("keeps what is the same, or said only once", () => {
    const whole = { license: "MIT", hash: { alg: "SHA-512", hex: sha512 }, url };
    assert.deepEqual(two(registry, registry), whole);
    assert.deepEqual(two(registry, {}), whole);
    assert.deepEqual(two({}, registry), whole);
    assert.deepEqual(two(registry, { resolved: "https://mirror.invalid/a.tgz", integrity: hash(sha512) }), whole);
  });
  it("does the same for Cargo", () => {
    const crate = (source: string) => `[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "${source}"\n`;
    const f = facts({
      "Cargo.toml": '[package]\nname = "m"\nversion = "0.1.0"\n[dependencies]\na = "1"\n',
      "Cargo.lock": `version = 4\n${crate("git+https://host.invalid/a?branch=x#abc")}${crate("registry+x")}checksum = "${"ef".repeat(32)}"\n`,
    });
    assert.deepEqual(f["a@1.0.0"], { mixed: true });
  });
});

it("leaves passwords and tokens out of a version that is an address, as npm 6 writes it", () => {
  const lock = {
    lockfileVersion: 1,
    dependencies: {
      a: { version: "https://u:SECRET@host.invalid/a.tgz?token=SECRET", requires: { b: "*" } },
      b: { version: "git+https://SECRET@host.invalid/b.git#abc" },
      c: { version: "https://u:SECRET@[broken/c.tgz" },
    },
  };
  const a = analyze(repo({ "package.json": JSON.stringify(root), "package-lock.json": JSON.stringify(lock) }), {
    source: "worktree",
  });
  assert.ok(!JSON.stringify([a.inventory, a.ext, a.resolved, a.facts, a.entryKinds, a.extEco]).includes("SECRET"));
  assert.deepEqual(a.inventory.map((x) => bare(x.key)).sort(), [
    "a@https://host.invalid/a.tgz",
    "b@git+https://host.invalid/b.git#abc",
    "c@",
  ]);
  // The graph uses the same names as the list
  const [pkg] = a.pkgs;
  assert.deepEqual(a.resolved[pkg.id].map(bare), ["a@https://host.invalid/a.tgz"]);
});
