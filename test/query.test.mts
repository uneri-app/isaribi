import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseQuery } from "../web/src/answer.js";

describe("parseQuery", () => {
  const cases: [string, unknown][] = [
    ["a", { name: "a", version: null }],
    [" a@1.0.0 ", { name: "a", version: "1.0.0" }],
    ["@s/a", { name: "@s/a", version: null }],
    ["@s/a@1.0.0-rc.1", { name: "@s/a", version: "1.0.0-rc.1" }],
    ["g:a@31.1-jre", { name: "g:a", version: "31.1-jre" }],
    ["", { error: "empty" }],
    ["a@", { error: "range" }],
    ["a@^1.0.0", { error: "range" }],
    ["a@1.x", { error: "range" }],
    ["a@latest", { error: "range" }],
    // The notations of the package managers themselves
    ["flask==1.0", { name: "flask", version: "1.0" }],
    ["flask == 1.0", { name: "flask", version: "1.0" }],
    ["uvicorn[standard]==1.0", { name: "uvicorn", version: "1.0" }],
    ["g:c:1.0", { name: "g:c", version: "1.0" }],
    ["g:c", { name: "g:c", version: null }],
    ["pkg:npm/%40s/a@1.0.0", { name: "@s/a", version: "1.0.0", eco: "npm" }],
    ["pkg:maven/g.h/c@1.0?type=jar", { name: "g.h:c", version: "1.0", eco: "maven" }],
    ["npm:@s/a@1.0.0", { name: "@s/a", version: "1.0.0", eco: "npm" }],
    ["Cargo: semver", { name: "semver", version: null, eco: "cargo" }],
    ["maven:g:c:1.0", { name: "g:c", version: "1.0", eco: "maven" }],
    ["npm:", { error: "empty" }],
    ["pkg:golang/example.invalid/x@v1.0.0#sub", { name: "example.invalid/x", version: "v1.0.0" }],
    ["example.invalid/~user/x", { name: "example.invalid/~user/x", version: null }],
    ["flask>=1.0", { error: "range" }],
    ["flask==1.*", { error: "range" }],
    ["flask 1.0", { error: "range" }],
    ["g:c:jar:1.0", { error: "range" }],
    ["g:c:LATEST", { error: "range" }],
  ];
  for (const [text, want] of cases)
    it(`parses ${JSON.stringify(text)}`, () => assert.deepEqual(parseQuery(text), want));
});
