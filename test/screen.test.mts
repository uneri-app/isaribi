// What the browser shows for one answer, drawn to HTML without a browser.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { analyze } from "../src/generic.mts";
import { answer } from "../web/src/answer.js";
import { text as en } from "../web/src/locales/en.js";
import { text as ja } from "../web/src/locales/ja.js";
import { npmLock, repo } from "./helpers.mts";

const out = mkdtempSync(join(tmpdir(), "isaribi-screen-"));
after(() => rmSync(out, { recursive: true, force: true }));
await build({
  stdin: {
    contents: `export { Result } from "./Result.jsx"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";`,
    resolveDir: fileURLToPath(new URL("../web/src/", import.meta.url)),
    loader: "js",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  outfile: join(out, "screen.cjs"),
  define: { "process.env.NODE_ENV": '"production"' },
});
const { Result, createElement, renderToStaticMarkup } = createRequire(import.meta.url)(join(out, "screen.cjs"));

type Files = Record<string, string>;
const draw = (files: Files, q: string, lang: "en" | "ja" = "en", opts = {}, extra = {}): string => {
  const a = { ...analyze(repo(files, opts), { source: "worktree" }), analyzedAt: "2026-12-26T05:03:00.000Z", ...extra };
  return renderToStaticMarkup(createElement(Result, { x: answer(a, q), a, t: { en, ja }[lang], lang })).replaceAll(
    "&#x27;",
    "'",
  );
};
const beforeDetails = (html: string) => html.split("<details")[0];
const npm = (root: object, packages: Record<string, object>): Files => ({
  "package.json": JSON.stringify({ name: "my-app", ...root }),
  "package-lock.json": npmLock({ "": { name: "my-app", ...root }, ...packages }),
});
const used = npm(
  { dependencies: { b: "1.0.0" } },
  { "node_modules/b": { version: "1.0.0", dependencies: { a: "1.2.3" } }, "node_modules/a": { version: "1.2.3" } },
);

describe("the screen of one answer", () => {
  for (const [lang, t] of [
    ["en", en],
    ["ja", ja],
  ] as const) {
    it(`shows the answer, the use, the version and the commit first, and folds the paths (${lang})`, () => {
      const html = draw(used, "a", lang, {}, { repo: "my-repo", head: "1a2b3c4" });
      // find.css lights the lamp for this class
      for (const s of ['class="answer yes"', `<h1>${t.state.yesProd}</h1>`, "1.2.3", "my-repo", "1a2b3c4"])
        assert.ok(beforeDetails(html).includes(s), s);
      assert.ok(!beforeDetails(html).includes("b@1.0.0"));
      assert.match(html, /<details(?![^>]*\sopen)[^>]*>[\s\S]*b@1\.0\.0[\s\S]*<\/details>/);
    });
    it(`does not say "only" when a list that may use it in production was not read (${lang})`, () => {
      const files = npm({ devDependencies: { a: "1.0.0" } }, { "node_modules/a": { version: "1.0.0", dev: true } });
      const top = beforeDetails(draw({ ...files, "app/pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, "a", lang));
      for (const s of ['class="answer yes"', `<h1>${t.state.yesDevUnsure}</h1>`, "app/pnpm-lock.yaml"])
        assert.ok(top.includes(s), s);
      assert.ok(!top.includes(t.scope.dev));
    });
    it(`says the use once: in the answer, or beside each version when they differ (${lang})`, () => {
      assert.ok(!beforeDetails(draw(used, "a", lang)).includes(t.usedFor));
      const files = npm(
        { dependencies: { a: "2.0.0" }, devDependencies: { b: "1.0.0" } },
        {
          "node_modules/a": { version: "2.0.0" },
          "node_modules/b": { version: "1.0.0", dev: true, dependencies: { a: "1.0.0" } },
          "node_modules/b/node_modules/a": { version: "1.0.0", dev: true },
        },
      );
      const top = beforeDetails(draw(files, "a", lang));
      for (const s of [`<h1>${t.state.yesProd}</h1>`, t.scope.prod, t.scope.dev]) assert.ok(top.includes(s), s);
    });
    it(`says what could not be read next to the answer (${lang})`, () => {
      const top = beforeDetails(draw({ "Gemfile.lock": "" }, "rails", lang));
      for (const s of [t.state.unknown, "Gemfile.lock", t.why.unsupported, "bundle list"])
        assert.ok(top.includes(s), s);
    });
  }

  for (const [lang, t] of [
    ["en", en],
    ["ja", ja],
  ] as const)
    it(`offers the same list as an SBOM, in both formats (${lang})`, () => {
      const html = draw(used, "a", lang);
      assert.ok(html.includes(t.saveSbom));
      for (const file of ["./sbom.cdx.json", "./sbom.spdx.json"]) assert.ok(html.includes(`href="${file}"`), file);
    });

  it("names the tag it was asked about, and the commit behind it", () => {
    const commit = "1a2b3c4d5e6f";
    const release = { repo: "my-repo", head: "1a2b3c4", commit, source: "commit" };
    const top = beforeDetails(draw(used, "a", "en", {}, { ...release, ref: "v1.2.0" }));
    assert.ok(top.includes("my-repo, v1.2.0, which is commit 1a2b3c4"));
    assert.ok(
      beforeDetails(draw(used, "a", "en", {}, { ...release, ref: commit })).includes("my-repo, commit 1a2b3c4 ("),
    );
  });

  it("answers no, with the versions that are there, and folds what it did not cover", () => {
    const html = draw({ ...used, "examples/x/Gemfile.lock": "" }, "a@9.9.9");
    assert.ok(beforeDetails(html).includes(en.state.noOutsideUnsure));
    assert.ok(beforeDetails(html).includes("1.2.3"));
    assert.ok(!beforeDetails(html).includes("Gemfile.lock"));
    assert.ok(html.includes("examples/x/Gemfile.lock"));
  });
  it("puts the use next to each version when they differ", () => {
    const html = beforeDetails(
      draw(
        npm(
          { dependencies: { a: "2.0.0" }, devDependencies: { b: "1.0.0" } },
          {
            "node_modules/a": { version: "2.0.0" },
            "node_modules/b": { version: "1.0.0", dependencies: { a: "1.0.0" } },
            "node_modules/b/node_modules/a": { version: "1.0.0" },
          },
        ),
        "a",
      ),
    );
    assert.match(html, new RegExp(`2\\.0\\.0[^0-9]*${en.scope.prod}[\\s\\S]*1\\.0\\.0[^0-9]*${en.scope.dev}`));
  });
  it("says when the package manager does not record the use", () =>
    assert.ok(
      beforeDetails(
        draw({ "package.json": '{"name":"r","dependencies":{"w":"1.0.0"},"devDependencies":{"a":"1.0.0"}}' }, "a"),
      ).includes(en.state.yesUnknown),
    ));
  it("shows names from the repository as text", () => {
    const html = draw(used, "a", "en", {}, { repo: "<script>x</script>" });
    assert.ok(html.includes("&lt;script&gt;") && !html.includes("<script>"));
  });
  it("shows the version that is only in examples next to the answer", () => {
    const html = draw({ "examples/x/package-lock.json": used["package-lock.json"] }, "a");
    assert.ok(beforeDetails(html).includes(en.state.outside) && beforeDetails(html).includes("1.2.3"));
  });
  it("gives only the product's files as the reason, and folds those of examples", () => {
    const html = draw({ "Gemfile.lock": "", "examples/x/composer.lock": "" }, "rails");
    assert.ok(beforeDetails(html).includes("Gemfile.lock") && !beforeDetails(html).includes("composer.lock"));
    assert.ok(html.includes("examples/x/composer.lock") && html.includes(en.notCovered(1)));
  });
  it("has no level of heading missing, and only pairs in its lists of facts", () => {
    const cargo = 'version = 4\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n';
    const html = draw({ ...used, "Cargo.lock": cargo }, "a");
    assert.match(html, /<h2[^>]*>crates\.io/);
    const levels = [...html.matchAll(/<h(\d)/g)].map((m) => Number(m[1]));
    assert.ok(
      levels.every((n, i) => i === 0 || n <= levels[i - 1] + 1),
      String(levels),
    );
    assert.equal(html.match(/<dt/g)?.length, html.match(/<dd/g)?.length);
  });
  it("has no holes for a repository without commits", () => {
    const html = draw(used, "a", "en", { commit: false });
    assert.doesNotMatch(html, /undefined|null|Invalid Date/);
  });
  it("explains a question that cannot be answered", () => {
    assert.ok(draw(used, "a@^1").includes(en.error.range));
    assert.ok(draw(used, "a@1").includes("1.2.3"));
  });
  it("is in English only, when English is chosen", () => {
    for (const q of ["a", "zzz", "my-app", "a@9.9.9", "a@^1"])
      assert.doesNotMatch(
        draw({ ...used, "Gemfile.lock": "" }, q),
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
      );
  });
});
