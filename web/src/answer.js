// Decides the answer to "is this package in the repository?". The CLI, --json, the browser and the SBOM share it.
// Pure functions only: no React, no Node APIs.
import { bare, nameOf, verOf } from "./reach.js";

const LABEL = { cargo: "crates.io", npm: "npm", maven: "Maven", golang: "Go", pypi: "PyPI" };
const ECO_OF = Object.fromEntries(Object.entries(LABEL).map(([eco, label]) => [label, eco]));
const PKG_ECO = { cargo: "cargo", npm: "npm", maven: "maven", gradle: "maven", go: "golang", pypi: "pypi" };
const unique = (xs) => [...new Map(xs.map((x) => [JSON.stringify(x), x])).values()];
const RANK = { prod: 2, unknown: 1, dev: 0 };
/** The stronger of two scopes; false is no scope yet. */
export const stronger = (x, y) => (RANK[x] >= RANK[y] ? x : y);

// The files of each ecosystem that can end up unread. Gradle, sbt and the like install from the same place as Maven
const FILES = {
  npm: /^(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|deno\.lock)$/,
  cargo: /^Cargo\.(toml|lock)$/,
  maven:
    /^(pom\.xml|build\.gradle(\.kts)?|gradle\.lockfile|libs\.versions\.toml|build\.sbt|ivy\.xml|project\.clj|deps\.edn)$/,
};
/** Whether an unread file may list packages of the asked ecosystem. A submodule, or an unread list of them, may hold anything. */
const mayList = (eco, u) => {
  const file = u.path.slice(u.path.lastIndexOf("/") + 1);
  return !eco || u.why === "submodule" || file === ".gitmodules" || FILES[eco].test(file);
};

// The name and version of a package URL, as advisories write them: pkg:npm/%40s/a@1.0.0, pkg:maven/g/a@1.0
function fromPurl(text) {
  const [, type, rest] = text.match(/^pkg:(\w+)\/([^?#]+)/) ?? [];
  if (!type) return null;
  let path = rest;
  try {
    path = decodeURIComponent(rest);
  } catch {}
  const i = path.lastIndexOf("@");
  const [name, version] = i > 0 ? [path.slice(0, i), path.slice(i)] : [path, ""];
  return (type in FILES ? `${type}:` : "") + (type === "maven" ? name.replace("/", ":") : name) + version;
}

/**
 * Splits "name" or "name@version", also when written the way pip (a==1.0) or Maven (g:a:1.0) do, or as a package URL.
 * "npm:", "cargo:" or "maven:" in front asks about that ecosystem only, and so does a package URL.
 * Ranges and tags are errors: only an exact version can be looked up.
 */
export function parseQuery(text) {
  const [, prefix, rest] = (fromPurl(text.trim()) ?? text.trim()).match(/^(?:(npm|cargo|maven):)?(.*)$/is);
  const only = prefix && { eco: prefix.toLowerCase() };
  const t = rest
    .trim()
    .replace(/^([\w.-]+)\s*(?:\[[^\]]*\])?\s*={2,3}\s*/, "$1@")
    .replace(/^([^:@/\s]+:[^:@/\s]+):([^:@/\s]+)$/, "$1@$2");
  if (!t) return { error: "empty" };
  const i = t.lastIndexOf("@");
  const name = i > 0 ? t.slice(0, i) : t;
  if (/[\s=<>^,;[\]]|~=|!=|:.*:/.test(name)) return { error: "range" };
  if (i <= 0) return { name, version: null, ...only };
  const version = t.slice(i + 1);
  if (!/^v?\d[\w.+-]*$/.test(version) || /\.[x*](\.|$)/i.test(version)) return { error: "range" };
  return { name, version, ...only };
}

const canonical = (eco, name) => {
  const n = name.toLowerCase();
  if (eco === "cargo") return n.replaceAll("_", "-");
  if (eco === "pypi") return n.replace(/[-_.]+/g, "-");
  return n;
};
const sameName = (eco, name, asked) =>
  canonical(eco, name) === canonical(eco, asked) ||
  (eco === "maven" && name.toLowerCase().endsWith(`:${asked.toLowerCase()}`));
// PyPI and Maven take 4.2 and 4.2.0 for one version, and 4.2 is a complete version there
const shortVersions = (eco) => eco === "pypi" || eco === "maven";
// Go writes v1.2.3 where people may ask for 1.2.3. Advisories leave out build metadata (+incompatible, +wasi-snapshot)
const plain = (eco, version) => {
  if (shortVersions(eco)) return version.replace(/^(\d+(?:\.\d+)*?)(?:\.0+)+$/, "$1");
  return eco === "golang" ? version.replace(/^v/, "") : version;
};
const sameVersion = (eco, version, asked) => {
  const v = plain(eco, version);
  return v === plain(eco, asked) || (!asked.includes("+") && v.replace(/\+.*$/, "") === plain(eco, asked));
};
const isPartOf = (eco, version, asked) =>
  !(shortVersions(eco) && asked.includes(".")) && plain(eco, version).startsWith(`${plain(eco, asked)}.`);

/** Whether an internal package pulls in an entry for production or only for development. */
export const entryScope = (a, pkgId, key) => a.entryKinds[pkgId]?.[key] ?? "unknown";

/** Breadth-first from the entries: every reached key, and the key it was reached from. */
function walk(a, starts) {
  const prev = new Map(starts.map((s) => [s, null]));
  for (const x of prev.keys()) for (const y of a.ext[x] ?? []) if (!prev.has(y)) prev.set(y, x);
  return prev;
}
const pathTo = (prev, key) => {
  const keys = [];
  for (let k = key; k; k = prev.get(k)) keys.unshift(bare(k));
  return keys;
};

/**
 * Every (internal package, matching external key) pair, with the shortest path of the strongest scope.
 * The package manager's list (the lockfile) decides what is there; the graph only adds paths and scopes.
 */
function findHits(a, { name, eco: only }) {
  const asked = (eco, n) => (!only || eco === only) && sameName(eco, n, name);
  const listed = new Map(a.inventory.filter((x) => asked(x.eco, nameOf(x.key))).map((x) => [x.key, x.eco]));
  const hits = new Map(); // package id -> key -> hit
  for (const p of a.pkgs) {
    const found = new Map();
    hits.set(p.id, found);
    const starts = a.resolved[p.id] ?? [];
    if (!p.locked)
      // Without a lockfile the manifest is the only list there is
      for (const d of p.declared)
        if (asked(d.eco, d.name)) {
          const key = `${d.name}@${d.version ?? d.spec ?? ""}`;
          const hit = { pkg: p, key, eco: d.eco, version: d.version, spec: d.spec, via: null, scope: d.scope };
          if (!found.has(key) || RANK[found.get(key).scope] < RANK[d.scope]) found.set(key, { ...hit, path: [key] });
        }
    for (const scope of ["prod", "unknown", "dev"]) {
      const prev = walk(
        a,
        starts.filter((s) => entryScope(a, p.id, s) === scope),
      );
      for (const key of prev.keys()) {
        const eco = listed.get(key);
        if (eco && !found.has(key))
          found.set(key, { pkg: p, key, eco, version: verOf(key) || null, via: null, scope, path: pathTo(prev, key) });
      }
    }
  }
  // An internal package also has what the internal packages it relies on have
  const byId = new Map(a.pkgs.map((p) => [p.id, p]));
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of a.pkgs)
      for (const e of p.internal) {
        if (e.kind === "dev") continue;
        for (const [key, hit] of hits.get(e.to) ?? []) {
          // Not known to be for production here, whatever it is for there
          const h = e.kind === "unknown" && hit.scope === "prod" ? { ...hit, scope: "unknown" } : hit;
          const cur = hits.get(p.id).get(key);
          if (cur && RANK[cur.scope] >= RANK[h.scope]) continue;
          hits.get(p.id).set(key, { ...h, pkg: p, via: byId.get(e.to) });
          grew = true;
        }
      }
  }
  const out = [...hits.values()].flatMap((m) => [...m.values()]);
  // Listed means present, even when no path reaches it
  const reached = new Set(out.map((h) => h.key));
  for (const [key, eco] of listed)
    if (!reached.has(key)) out.push({ pkg: null, key, eco, version: verOf(key) || null, scope: "unknown" });
  return out;
}

const byVersion = (x, y) => (y.version ?? "").localeCompare(x.version ?? "", "en", { numeric: true });

function group(hits) {
  const ecos = new Map();
  for (const h of hits) {
    const e = ecos.get(h.eco) ?? ecos.set(h.eco, new Map()).get(h.eco);
    const { version, spec = null } = h;
    const id = version ?? `declared ${spec}`;
    const v = e.get(id) ?? { version, spec, scope: h.scope, paths: [] };
    v.scope = stronger(v.scope, h.scope);
    if (h.pkg)
      v.paths.push({
        id: h.pkg.id,
        pkg: h.pkg.name,
        dir: h.pkg.dir,
        via: h.via?.name ?? null,
        viaId: h.via?.id ?? null,
        path: h.path,
        scope: h.scope,
      });
    e.set(id, v);
  }
  return [...ecos]
    .map(([eco, vs]) => {
      const versions = [...vs.values()].sort(byVersion);
      for (const v of versions)
        v.paths.sort((x, y) => RANK[y.scope] - RANK[x.scope] || !!x.via - !!y.via || x.path.length - y.path.length);
      return { eco: LABEL[eco], scope: versions.map((v) => v.scope).reduce(stronger), versions };
    })
    .sort((x, y) => x.eco.localeCompare(y.eco));
}

/** Matches in examples, tests and the like. */
const findOutside = (a, { name, version, eco }) => {
  const places = a.outside
    .filter((o) => !eco || o.eco === eco)
    .filter((o) => sameName(o.eco, o.name, name))
    .filter((o) => version === null || o.version === null || sameVersion(o.eco, o.version, version))
    .map((o) => ({ eco: LABEL[o.eco], version: o.version, spec: o.spec, path: o.path }));
  // A lockfile can hold one version in several places of its own
  return unique(places).sort((x, y) => byVersion(x, y) || x.path.localeCompare(y.path));
};

/** The dependencies a package declares that its lockfile does not have. A peer may be left out on purpose. */
export function notLocked(a, p, name) {
  const declared = p.locked ? p.declared.filter((d) => !d.peer && (!name || sameName(d.eco, d.name, name))) : [];
  if (!declared.length) return [];
  const has = new Set(a.inventory.map((x) => `${x.eco} ${canonical(x.eco, nameOf(x.key))}`));
  return declared.filter((d) => !has.has(`${d.eco} ${canonical(d.eco, d.name)}`));
}

/** What has no readable list, and, for the asked name only, what is declared but missing from its lockfile. */
function unreadFor(a, { name, eco }) {
  const stale = a.pkgs.filter((p) => notLocked(a, p, name).some((d) => !eco || d.eco === eco));
  const unread = a.unread.filter((u) => mayList(eco, u));
  return {
    unread: [
      // What decides the answer comes first: the lists on the screens are capped
      ...[...unread]
        .sort((x, y) => x.outside - y.outside)
        .map(({ path, why, run, outside }) => ({ path, why, run, outside })),
      ...stale.map((p) => ({ path: p.manifest, why: "declared-not-locked", run: p.lockCommand, outside: false })),
    ],
    blind: unread.some((u) => !u.outside),
  };
}

/** Answers "name" or "name@version" for an analysis (src/generic.mts). */
export function answer(a, text) {
  const q = parseQuery(text);
  const rest = { ecosystems: [], otherVersions: [], outside: [], unread: [] };
  if (q.error) return { query: { name: text.trim(), version: null }, error: q.error, presence: "unknown", ...rest };
  const all = findHits(a, q);
  const { unread, blind } = unreadFor(a, q);
  const outside = findOutside(a, q);
  const reply = (presence, more) => ({ query: q, error: null, presence, ...rest, outside, unread, ...more });
  const known = all.filter((h) => h.version !== null);
  const asked = q.version === null ? all : known.filter((h) => sameVersion(h.eco, h.version, q.version));
  if (asked.length) return reply("present", { ecosystems: group(asked) });
  // A place outside the product counts too: "a@1" must not read as absent when 1.0.0 is under examples/
  const elsewhere = findOutside(a, { ...q, version: null });
  const partial = [...known, ...elsewhere.filter((o) => o.version !== null).map((o) => ({ ...o, eco: ECO_OF[o.eco] }))]
    .filter((h) => isPartOf(h.eco, h.version, q.version ?? ""))
    .map((h) => ({ eco: LABEL[h.eco], version: h.version }));
  const otherVersions = group(known).flatMap((e) => e.versions.map((v) => ({ eco: e.eco, version: v.version })));
  if (q.version !== null && partial.length && !outside.some((o) => o.version !== null))
    return reply("unknown", { error: "partial-version", otherVersions: unique(partial) });
  const undecided = all.filter((h) => h.version === null);
  // Listed is present, wherever the list is. A range outside the product does not say that the asked version is there
  if (outside.some((o) => q.version === null || o.version !== null))
    return reply("outside", { ecosystems: group(undecided), otherVersions });
  if (undecided.length) return reply("unknown", { ecosystems: group(undecided), otherVersions });
  const ofAsked = a.pkgs.filter((p) => p.name !== "(root)" && (!q.eco || PKG_ECO[p.eco] === q.eco));
  if (ofAsked.some((p) => sameName(PKG_ECO[p.eco], p.name, q.name))) return reply("own");
  return reply(blind ? "unknown" : "absent", { otherVersions });
}

/** The paths of an answer, one per package and version, with the package itself: what the screens draw. */
export function toHits(x, a) {
  const byId = new Map(a.pkgs.map((p) => [p.id, p]));
  return x.ecosystems.flatMap((e) =>
    e.versions.flatMap((v) =>
      v.paths.map((p) => {
        const pkg = byId.get(p.id);
        const via = byId.get(p.viaId) ?? null;
        return { pkg, via, path: p.path, eco: e.eco, version: v.version, scope: p.scope, locked: pkg.locked };
      }),
    ),
  );
}
