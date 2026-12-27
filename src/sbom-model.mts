// What goes into an SBOM, whatever the format. CycloneDX (sbom-export.mts) and SPDX (sbom-spdx.mts) only write it down.
// The scope of a package is the one that `find` answers.
import { randomUUID } from "node:crypto";
import { entryScope, notLocked } from "../web/src/answer.js";
import { type Analysis, bare, type Declared, type ExtEco, type Scope } from "./generic.mts";
import { type Facts, splitAt } from "./inventory.mts";
import { type License, licenseOf } from "./license.mts";
import type { Why } from "./unread.mts";

export interface Property {
  name: string;
  value: string;
}
export interface Part {
  ref: string; // unique in the SBOM, and the same every time it is made
  name: string;
  group?: string;
  version?: string;
  purl?: string;
  scope?: Scope; // not for the packages of the repository itself
  license: License | null;
  hash?: Facts["hash"];
  url?: string;
  notes: Property[];
  dependsOn: { ref: string; dev: boolean }[];
}
export interface SbomModel {
  id: string;
  created: string; // RFC 3339, to the second
  name: string;
  version?: string;
  author?: string;
  complete: "complete" | "incomplete" | "unknown";
  notes: Property[];
  root: string; // the ref of the repository
  own: string[]; // the refs of its packages
  parts: Part[];
}
export interface Tool {
  name: string;
  version: string;
}

// The package URL. The @ of an npm scope becomes %40
function purl(eco: ExtEco, name: string, version: string): string {
  const part = encodeURIComponent;
  const at = version ? `@${part(version)}` : "";
  if (eco === "npm") return `pkg:npm/${name.split("/").map(part).join("/")}${at}`;
  if (eco === "golang") return `pkg:golang/${name.split("/").map(part).join("/")}${at}`;
  if (eco === "maven") return `pkg:maven/${name.split(":").map(part).join("/")}${at}`;
  return `pkg:${eco}/${part(name)}${at}`;
}
const named = (eco: ExtEco, full: string) => {
  const [group, name] = eco === "maven" && full.includes(":") ? full.split(":") : [undefined, full];
  return { group, name };
};
const RANK: Record<Scope, number> = { prod: 2, unknown: 1, dev: 0 };

// The same scope as find: one name and version in several places gets the strongest, production > unknown > development only
function scopes(a: Analysis) {
  const best = new Map<string, Scope>();
  const id = (eco: string, key: string) => `${eco}:${bare(key)}`;
  const raise = (k: string, scope: Scope) => {
    const cur = best.get(k);
    if (!cur || RANK[cur] < RANK[scope]) best.set(k, scope);
  };
  const byKey = new Map<string, Scope>();
  for (const scope of ["prod", "unknown", "dev"] as const) {
    const seen = new Set(
      a.pkgs.flatMap((p) => (a.resolved[p.id] ?? []).filter((k) => entryScope(a, p.id, k) === scope)),
    );
    for (const k of seen) for (const y of a.ext[k] ?? []) seen.add(y);
    for (const k of seen) if (!byKey.has(k)) byKey.set(k, scope);
  }
  for (const { key, eco } of a.inventory) raise(id(eco, key), byKey.get(key) ?? "unknown");
  for (const p of a.pkgs)
    if (!p.locked) for (const d of p.declared) if (d.version) raise(id(d.eco, `${d.name}@${d.version}`), d.scope);
  return (eco: string, key: string): Scope => best.get(id(eco, key)) ?? "unknown";
}

const counted = (paths: string[]) => {
  const n = new Map<string, number>();
  for (const p of paths) n.set(p, (n.get(p) ?? 0) + 1);
  return [...n].sort(([x], [y]) => (x < y ? -1 : 1));
};

/** What should be in the SBOM and is not: files that could not be read, and declarations without a version. */
export function gaps(a: Analysis): { path: string; why: Why | "no-exact-version"; names: string[] }[] {
  const named = (path: string, why: "declared-not-locked" | "no-exact-version", ds: Declared[]) =>
    ds.length ? [{ path, why, names: [...new Set(ds.map((d) => d.name))].sort() }] : [];
  return [
    ...a.unread.filter((u) => !u.outside).map((u) => ({ path: u.path, why: u.why, names: [] })),
    ...a.pkgs.flatMap((p) => [
      ...named(p.manifest, "declared-not-locked", notLocked(a, p)),
      ...named(p.manifest, "no-exact-version", p.locked ? [] : p.declared.filter((d) => !written(p).includes(d))),
    ]),
  ];
}
// Without a lockfile, only what is declared with a decided version, or (Maven) with a version that a parent outside or a BOM decides
const written = (p: Analysis["pkgs"][number]) =>
  p.locked ? [] : p.declared.filter((d) => d.version || p.eco === "maven");

/** About the SBOM as a whole: what it was made from, and what is missing from it. */
function notes(a: Analysis, author: string | undefined): Property[] {
  const all: [string, string | undefined][] = [
    ["isaribi:source", a.source === "commit" ? "commit" : "files on disk"],
    ["isaribi:commit", a.commit || "unknown"],
    ["isaribi:ref", a.ref],
    ["isaribi:uncommittedChanges", a.source === "worktree" ? String(a.dirty || !a.commit) : undefined],
    ["isaribi:author", author ? undefined : "unknown"],
    ["isaribi:producer", "unknown for every package: lockfiles do not name who makes a package"],
    ...a.locks.map((l): [string, string] => ["isaribi:lockfile", `${l.path}${l.ok ? "" : " (could not be read)"}`]),
    ...gaps(a).map((g): [string, string] => [
      "isaribi:notRead",
      `${g.path}: ${g.why}${g.names.length ? ` (${g.names.join(", ")})` : ""}`,
    ]),
    // Examples, tests and the like, which are not part of the product
    ...counted(a.outside.map((o) => o.path)).map(([p, n]): [string, string] => [
      "isaribi:outside",
      `${p}: ${n} packages`,
    ]),
    ...a.unread.filter((u) => u.outside).map((u): [string, string] => ["isaribi:outside", `${u.path}: ${u.why}`]),
  ];
  return all.flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]));
}

export function sbomModel(a: Analysis, opts: { author?: string } = {}): SbomModel {
  const scopeOf = scopes(a);
  const lockOf = new Map(a.inventory.map((x) => [x.key, x]));
  const refOf = (key: string) => {
    const x = lockOf.get(key);
    const [name, version] = splitAt(bare(key));
    return x && `${purl(x.eco, name, version)}#${x.lock}`;
  };
  const declRef = (d: Declared) => `${purl(d.eco, d.name, d.version ?? "")}#declared`;
  const declared = new Map<string, Declared>();
  for (const d of a.pkgs.flatMap(written)) {
    const cur = declared.get(declRef(d));
    if (!cur || RANK[cur.scope] < RANK[d.scope]) declared.set(declRef(d), d);
  }
  const unique = (deps: Part["dependsOn"]) => {
    const by = new Map<string, boolean>();
    for (const d of deps) by.set(d.ref, d.dev && (by.get(d.ref) ?? true));
    return [...by].map(([ref, dev]) => ({ ref, dev }));
  };
  const own = a.pkgs.map(
    (p): Part => ({
      ref: p.id,
      name: p.name,
      license: null,
      notes: [
        { name: "isaribi:firstParty", value: "true" },
        { name: "isaribi:path", value: p.dir || "." },
        { name: "isaribi:manifest", value: p.manifest },
        ...["version", "license", "hash"].map((x) => ({ name: `isaribi:${x}`, value: "unknown" })),
      ],
      dependsOn: unique([
        ...p.internal.map((e) => ({ ref: e.to, dev: e.kind === "dev" })),
        ...(a.resolved[p.id] ?? []).flatMap((k) => {
          const ref = refOf(k);
          return ref ? [{ ref, dev: entryScope(a, p.id, k) === "dev" }] : [];
        }),
        ...written(p).map((d) => ({ ref: declRef(d), dev: d.scope === "dev" })),
      ]),
    }),
  );
  const external = (eco: ExtEco, full: string, version: string, scope: Scope, facts: Facts, extra: Property[]) => {
    const license = licenseOf(facts.license);
    const unknown = [
      ["isaribi:version", version],
      ["isaribi:license", license],
      ["isaribi:hash", facts.hash],
      ["isaribi:scope", scope !== "unknown"],
    ].flatMap(([name, known]) => (known ? [] : [{ name: String(name), value: "unknown" }]));
    return {
      ...named(eco, full),
      version: version || undefined,
      purl: purl(eco, full, version),
      scope,
      license,
      hash: facts.hash,
      url: facts.url,
      notes: [...extra, ...(facts.mixed ? [{ name: "isaribi:severalSources", value: "true" }] : []), ...unknown],
    };
  };
  const locked = [...lockOf.keys()].sort().map((key): Part => {
    const [name, version] = splitAt(bare(key));
    const eco = lockOf.get(key)?.eco as ExtEco;
    return {
      ref: refOf(key) as string,
      ...external(eco, name, version, scopeOf(eco, key), a.facts[key] ?? {}, []),
      dependsOn: unique((a.ext[key] ?? []).flatMap((k) => refOf(k) ?? []).map((ref) => ({ ref, dev: false }))),
    };
  });
  const declaredOnly = [...declared].map(([ref, d]): Part => {
    const value = d.version
      ? "manifest; there is no lockfile, so indirect dependencies are missing"
      : "manifest; the version is set outside of the repository, by a parent or a BOM";
    const scope = d.version ? scopeOf(d.eco, `${d.name}@${d.version}`) : d.scope;
    return {
      ref,
      ...external(d.eco, d.name, d.version ?? "", scope, {}, [{ name: "isaribi:resolvedFrom", value }]),
      dependsOn: [],
    };
  });
  return {
    id: randomUUID(),
    created: `${new Date().toISOString().slice(0, 19)}Z`,
    name: a.repo,
    version: a.tag ?? (a.commit ? `${a.commit}${a.dirty ? "+uncommitted" : ""}` : undefined),
    author: opts.author,
    complete: gaps(a).length ? "incomplete" : a.pkgs.length || a.locks.length ? "complete" : "unknown",
    notes: notes(a, opts.author),
    root: `repository:${a.repo}`,
    own: own.map((p) => p.ref),
    parts: [...own, ...locked, ...declaredOnly],
  };
}
