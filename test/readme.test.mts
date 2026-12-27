// The README says what isaribi reads. It must not fall behind the code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { notYet, unsupported } from "../src/unread.mts";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const files = (text: string) => [...text.matchAll(/`([^`\s]+\.[^`\s]+)`/g)].map((m) => m[1]);
const notRead = (file: string) => Boolean(notYet(file.replace("*", "x")) ?? unsupported(file.replace("*", "x")));
const [supported, rest] = readme.split("### Not supported yet");

describe("the list of package managers in the README", () => {
  it("names, as supported, only files that isaribi reads", () => {
    const listed = files(supported);
    for (const f of ["package-lock.json", "Cargo.lock", "pom.xml"]) assert.ok(listed.includes(f), f);
    assert.deepEqual(listed.filter(notRead), []);
  });
  it("names, as not supported, only files that isaribi reports", () => {
    const listed = files(rest.split("\n## ")[0]);
    for (const f of ["pnpm-lock.yaml", "yarn.lock", "go.mod", "build.gradle", "uv.lock", "poetry.lock"])
      assert.ok(listed.includes(f), f);
    assert.deepEqual(
      listed.filter((f) => !notRead(f)),
      [],
    );
  });
});
