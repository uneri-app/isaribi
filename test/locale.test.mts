import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { localeCookie, pickLocale } from "../web/src/locale.js";

const DIR = new URL("../web/src/locales/", import.meta.url);
type Text = { [key: string]: string | ((...args: never[]) => string) | Text };
const files = readdirSync(DIR).filter((f) => f.endsWith(".js"));
const locales = await Promise.all(
  files.map(async (f) => ({ file: f, ...((await import(new URL(f, DIR).href)) as { name: string; text: Text }) })),
);
// "why.broken: string", "more: function(1)"
const shape = (t: Text, at = ""): string[] =>
  Object.entries(t).flatMap(([k, v]) => {
    if (typeof v === "object") return shape(v, `${at}${k}.`);
    return [`${at}${k}: ${typeof v === "function" ? `function(${v.length})` : typeof v}`];
  });
const en = locales.find((l) => l.file === "en.js");

describe("the wording of the screens", () => {
  it("has English and Japanese", () =>
    assert.deepEqual(
      ["en.js", "ja.js"].filter((f) => files.includes(f)),
      ["en.js", "ja.js"],
    ));

  for (const l of locales) {
    it(`has a name and the same texts as English (${l.file})`, () => {
      assert.ok(l.name);
      const [mine, want] = [shape(l.text).sort(), shape(en?.text ?? {}).sort()];
      assert.deepEqual(
        { missing: want.filter((k) => !mine.includes(k)), extra: mine.filter((k) => !want.includes(k)) },
        { missing: [], extra: [] },
      );
    });
    it(`has no empty text, and never calls anything safe (${l.file})`, async () => {
      const source = JSON.stringify(l.text, (_, v) => (typeof v === "function" ? String(v) : v));
      // The last three are the same claims in Japanese
      assert.doesNotMatch(
        source,
        /\bsafe\b|not affected|\u5b89\u5168|\u5f71\u97ff\u306a\u3057|\u5f71\u97ff\u306f\u3042\u308a\u307e\u305b\u3093/i,
      );
      assert.doesNotMatch(source, /:""/);
    });
  }
});

describe("the choice of language", () => {
  it("is English until the reader chooses", () => assert.equal(pickLocale(["en", "ja"], ""), "en"));
  it("is what the cookie says", () => assert.equal(pickLocale(["en", "ja"], "x=1; isaribi_lang=ja; y=2"), "ja"));
  it("is English when the cookie names a language that is not there", () =>
    assert.equal(pickLocale(["en", "ja"], "isaribi_lang=xx"), "en"));
  it("is kept for a year, for every port of this computer", () =>
    assert.equal(localeCookie("ja"), "isaribi_lang=ja; Max-Age=31536000; Path=/; SameSite=Strict"));
});
