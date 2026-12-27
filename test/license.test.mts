import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import ids from "spdx-license-ids/index.json" with { type: "json" };
import deprecated from "spdx-license-ids/deprecated.json" with { type: "json" };
import { EXCEPTIONS } from "../src/spdx-exceptions.mts";
import { licenseOf } from "../src/license.mts";

for (const [text, want] of [
  ["MIT", { id: "MIT" }],
  ["mit", { id: "MIT" }],
  ["GPL-2.0", { id: "GPL-2.0" }], // deprecated, still in the list
  ["(MIT OR Apache-2.0)", { expression: "(MIT OR Apache-2.0)" }],
  ["GPL-2.0-only WITH Classpath-exception-2.0", { expression: "GPL-2.0-only WITH Classpath-exception-2.0" }],
  ["Apache-2.0+", { expression: "Apache-2.0+" }],
  ["MIT AND (BSD-3-Clause OR CC0-1.0)", { expression: "MIT AND (BSD-3-Clause OR CC0-1.0)" }],
  ["SEE LICENSE IN LICENSE.txt", { name: "SEE LICENSE IN LICENSE.txt" }],
  ["UNLICENSED", { name: "UNLICENSED" }],
  ["MIT/X11", { name: "MIT/X11" }],
  ["(MIT", { name: "(MIT" }],
  ["MIT OR", { name: "MIT OR" }],
  ["MIT, Apache-2.0", { name: "MIT, Apache-2.0" }],
  ["Apache-2.0 WITH Commons-Clause", { name: "Apache-2.0 WITH Commons-Clause" }],
  ["LicenseRef-acme", { expression: "LicenseRef-acme" }],
  ["DocumentRef-x:LicenseRef-acme", { name: "DocumentRef-x:LicenseRef-acme" }], // no such document is declared
  [undefined, null],
] as const)
  it(`reads the license ${JSON.stringify(text)}`, () => assert.deepEqual(licenseOf(text), want));

it("knows every exception of the SPDX list", () => {
  const schema = readFileSync(new URL("fixtures/schema/spdx.schema.json", import.meta.url), "utf8");
  const licenses = new Set([...ids, ...deprecated]);
  assert.deepEqual(EXCEPTIONS, (JSON.parse(schema).enum as string[]).filter((x) => !licenses.has(x)).sort());
});
