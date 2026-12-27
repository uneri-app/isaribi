import type { Analysis, Pkg, Scope } from "../../src/generic.mts";
import type { Unread } from "../../src/unread.mts";

export type { Scope };
export interface VersionHit {
  version: string | null; // null: declared, but not resolved
  spec: string | null; // the declared range when version is null
  scope: Scope;
  // may be empty. id and viaId tell apart packages with the same name; via is the internal package it comes through
  paths: {
    id: string;
    pkg: string;
    dir: string;
    via: string | null;
    viaId: string | null;
    path: string[];
    scope: Scope;
  }[];
}
export interface Query {
  name: string;
  version: string | null;
  eco?: "npm" | "cargo" | "maven"; // only when the question names one
}
export interface Answer {
  query: Query;
  error: null | "empty" | "range" | "partial-version";
  presence: "present" | "outside" | "own" | "absent" | "unknown"; // own: a package of the repository itself
  ecosystems: { eco: string; scope: Scope; versions: VersionHit[] }[];
  otherVersions: { eco: string; version: string }[]; // same name, not the asked version
  outside: { eco: string; version: string | null; spec: string | null; path: string }[];
  unread: (Unread & { outside: boolean })[]; // outside: in examples, tests and the like
}
export function parseQuery(text: string): Query | { error: "empty" | "range" };
export function stronger(x: Scope | false, y: Scope): Scope;
export function answer(a: Analysis, text: string): Answer;
export function notLocked(
  a: Analysis,
  p: Analysis["pkgs"][number],
  name?: string,
): Analysis["pkgs"][number]["declared"];
export function entryScope(a: Analysis, pkgId: string, key: string): Scope;
export interface Hit {
  pkg: Pkg;
  via: Pkg | null;
  path: string[];
  eco: string;
  version: string | null;
  scope: Scope;
  locked: boolean;
}
export function toHits(x: Answer, a: Analysis): Hit[];
