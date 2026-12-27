// Reads any repository, without configuration: its own packages, how they depend on each other, and what they depend on outside.
// Reads only manifests and lockfiles, from the files on disk or from a commit. Checks nothing out, installs nothing, asks nobody.
// In a clone that lacks files (a partial clone), what is missing is reported as not read. It is not fetched.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join as joinNative, posix } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml, parseAllDocuments } from "yaml";
import {
  type Facts,
  assertLockfile,
  inventory,
  type Listed,
  mergeFacts,
  pnpmPackage,
  splitAt,
  withoutSecrets,
} from "./inventory.mts";
import {
  inDir,
  lockCommand,
  showCommand,
  submoduleCommand,
  type Unread,
  unsupported,
  listCommand,
  notYet,
} from "./unread.mts";
import {
  type Catalog,
  addE,
  addEntry,
  catalogRefs,
  gradleKind,
  locksProduction,
  setKind,
  type GoMod,
  type Kind,
  gradleScope,
  goListed,
  gradleLockfile,
  mavenManifest,
  parseCatalog,
  parseGoMod,
  parsePom,
  type Pom,
  type RawDep,
  poetryLock,
  pyName,
  pyprojectManifest,
  requirementsManifest,
  uvLock,
} from "./more.mts";

const { join } = posix; // paths in the repository always have /

export type Eco = "cargo" | "npm" | "maven" | "gradle" | "go" | "pypi";
export type ExtEco = "cargo" | "npm" | "golang" | "pypi" | "maven";
export interface Pkg {
  id: string; // `${eco}:${name}`
  name: string;
  eco: Eco;
  dir: string; // from the root of the repository; "" for the root
  manifest: string;
  files: number; // files that belong to this package, without those of packages inside it
  direct: { name: string; spec: string; kind: Kind }[]; // direct dependencies outside the repository
  internal: { to: string; kind: Kind }[]; // dependencies on packages of this repository
  // Whether a lockfile covers this package. If not, what the manifest declares is the only list
  locked: boolean;
  declared: Declared[];
  lockCommand: string | null; // the command that makes the lockfile, or makes it again. Shown, never run
}
export type Scope = "prod" | "dev" | "unknown";
export interface Declared {
  name: string; // the real name, not an alias
  eco: ExtEco;
  version: string | null; // when the declaration alone decides one version
  spec: string | null; // otherwise, the range as it is declared
  scope: Scope;
  peer: boolean;
}
export interface Analysis {
  repo: string;
  head: string;
  date: string;
  files: number;
  pkgs: Pkg[];
  // What depends on what outside, from the lockfiles: name@version to name@version[]. Packages of this repository start with `fp:`
  ext: Record<string, string[]>;
  // a package of this repository: the external name@version it depends on directly, where a lockfile resolves them
  resolved: Record<string, string[]>;
  // a package of this repository: its entry keys (from resolved, or name@declared version without a lockfile), and what for
  entryKinds: Record<string, Record<string, Scope>>;
  locks: { path: string; kind: string; ok: boolean; note?: string }[];
  skipped: { path: string; why: string }[];
  // Lists that could not be read. outside: not part of the product (examples and the like)
  unread: (Unread & { outside: boolean })[];
  ecosystemsSeen: string[];
  // All external packages in the lockfiles, also those no path reaches. key has the same form as in ext
  inventory: { key: string; eco: ExtEco; lock: string }[];
  // What is outside the product (examples, tests). path: the lockfile, or the manifest that has no lockfile
  outside: { name: string; eco: ExtEco; version: string | null; spec: string | null; path: string }[];
  facts: Record<string, Facts>; // key of inventory: the license, hash and address written in the lockfile
  extEco: Record<string, ExtEco>; // which ecosystem an external name@version came from
  source: "commit" | "worktree"; // one commit, or the files on disk with changes that are not committed
  commit: string; // the full id of the commit; for the files on disk, the commit they are based on. Empty when there is none
  ref?: string; // the tag, branch or commit the user asked for
  tag?: string; // the name of the tag, when ref is one
  dirty: boolean; // a manifest or lockfile on disk differs from the commit
}

// Manifests of tests, examples and fixtures are not parts of what is shipped
const NOT_PRODUCT =
  /(^|\/)(node_modules|fixtures?|__fixtures__|__tests__|tests?|testdata|test-data|examples?|playground|e2e|benches|benchmarks?|templates?|template-[^/]+|vendor|third_party)(\/|$)/;
const IGNORED = /(^|\/)node_modules\//; // what is installed, not a list of it
const MANIFEST =
  /(^|\/)(Cargo\.toml|package\.json|pom\.xml|build\.gradle(\.kts)?|go\.mod|pyproject\.toml|setup\.py|Gemfile|composer\.json|.*\.csproj)$/;
const LOCKFILES = [
  "Cargo.lock",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "uv.lock",
  "poetry.lock",
  "gradle.lockfile",
];
const LOCK = new RegExp(`(^|/)(${LOCKFILES.join("|").replaceAll(".", "\\.")})$`);

// isaribi talks to nobody, and neither may the Git it starts. In a clone that lacks files, Git would fetch them by itself:
// the first variable turns that off (Git 2.45 and later), the second refuses every way to a remote (any version)
const OFFLINE = { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" };
const git = (repo: string, args: string[]) => {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 30, env: OFFLINE });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

/** Leaves out what this clone does not have. */
function readGitBlobs(repo: string, entries: { path: string; oid: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  // Git before 2.45 stops at a file it does not have, so go on after that one
  for (let k = 0; k < entries.length; k++) {
    const r = spawnSync("git", ["-C", repo, "cat-file", "--batch"], {
      input: `${entries
        .slice(k)
        .map((e) => e.oid)
        .join("\n")}\n`,
      maxBuffer: 1 << 30,
      env: OFFLINE,
    });
    const buf = r.stdout as Buffer;
    for (let i = 0; i < buf.length && k < entries.length; k++) {
      const nl = buf.indexOf(10, i);
      const size = Number(buf.subarray(i, nl).toString().split(" ")[2]);
      i = nl + 1;
      if (Number.isNaN(size)) continue; // "<id> missing"
      out.set(entries[k].path, buf.subarray(i, i + size).toString("utf8"));
      i += size + 1;
    }
  }
  return out;
}

function listTree(repo: string, commit: string): string {
  try {
    return git(repo, ["ls-tree", "-r", "-z", commit]);
  } catch {
    throw new Error(`Git could not list the files of ${commit.slice(0, 12)}: this clone does not have them all.
To get them, run: git ls-tree -r ${commit.slice(0, 12)} (isaribi does not run this)`);
  }
}

// An annotated tag stands for the commit it points at. No name in git starts with -
function commitOf(repo: string, ref: string): string {
  if (!ref || ref.startsWith("-")) return "";
  const r = spawnSync("git", ["-C", repo, "rev-parse", "--verify", "-q", `${ref}^{commit}`], {
    encoding: "utf8",
    env: OFFLINE,
  });
  return r.status === 0 ? r.stdout.trim() : "";
}
// From the URL of origin, so that the name of the folder does not matter
function repoName(repo: string): string {
  const url = spawnSync("git", ["-C", repo, "config", "--get", "remote.origin.url"], {
    encoding: "utf8",
  }).stdout.trim();
  const name = url
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .match(/[^/:\\]+$/)?.[0];
  return name ?? git(repo, ["rev-parse", "--show-toplevel"]).trim().split("/").pop() ?? "";
}

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

// ---- Manifests ----
export type Raw = {
  name: string;
  eco: Eco;
  dir: string;
  manifest: string;
  deps: RawDep[];
  tool?: string; // the tool that makes the lockfile, such as packageManager of package.json
  workspaces?: string[]; // workspaces of package.json (globs)
  overrides?: Set<string>; // names whose version may differ from what is declared (overrides and resolutions of package.json)
  dynamic?: boolean; // may have production dependencies that are not written here (dynamic in pyproject.toml, variables in build.gradle)
  complete?: boolean; // also lists all indirect dependencies, as the output of pip-compile does
};

// The directory of a workspace root: the names declared under an alias in [workspace.dependencies], to the real names
type CargoRenames = Map<string, Map<string, string>>;
function cargoManifest(path: string, text: string, renames: CargoRenames): Raw | null {
  const t = parseToml(text) as Record<string, any>;
  if (t.workspace) {
    const table = Object.entries<string | { package?: string }>(t.workspace.dependencies ?? {});
    renames.set(dirOf(path), new Map(table.map(([k, v]) => [k, (typeof v === "object" && v.package) || k])));
  }
  if (!t.package?.name) return null;
  const deps: Raw["deps"] = [];
  const take = (tbl: Record<string, any> | undefined, kind: Raw["deps"][number]["kind"]) => {
    for (const [k, v] of Object.entries(tbl ?? {})) {
      const name = (typeof v === "object" && v.package) || k;
      const spec =
        typeof v === "string" ? v : v.workspace ? "workspace" : v.path ? `path:${v.path}` : (v.version ?? v.git ?? "");
      deps.push({ name, spec: String(spec), kind });
    }
  };
  take(t.dependencies, "prod");
  take(t["dev-dependencies"], "dev");
  take(t["build-dependencies"], "build");
  for (const tg of Object.values(t.target ?? {}) as Record<string, any>[]) {
    take(tg.dependencies, "prod");
    take(tg["dev-dependencies"], "dev");
    take(tg["build-dependencies"], "build");
  }
  return { name: t.package.name, eco: "cargo", dir: dirOf(path), manifest: path, deps };
}

function npmManifest(path: string, text: string): Raw | null {
  const j = JSON.parse(text) as Record<string, any>;
  const deps: Raw["deps"] = [];
  const take = (o: Record<string, string> | undefined, kind: Raw["deps"][number]["kind"]) => {
    for (const [k, v] of Object.entries(o ?? {})) deps.push({ name: k, spec: String(v), kind });
  };
  take(j.dependencies, "prod");
  take(j.optionalDependencies, "prod");
  take(j.devDependencies, "dev");
  take(j.peerDependencies, "peer");
  const dir = dirOf(path);
  // A package.json without a name counts only when it declares dependencies, or is the root of workspaces
  if (!j.name && !deps.length && !(dir === "" && j.workspaces)) return null;
  const name = j.name ?? (dir ? path : "(root)"); // not the name of the directory, which may be the name of a library
  const globs = Array.isArray(j.workspaces) ? j.workspaces : j.workspaces?.packages;
  const workspaces = Array.isArray(globs) ? globs.map(String) : undefined;
  // The key can be a, a@1, b>a or **/a
  const overrides = new Set(
    [j.overrides, j.resolutions, j.pnpm?.overrides].flatMap((o) =>
      Object.keys(o ?? {}).flatMap((k) => k.match(/(@[^/>@]+\/[^/>@]+|[^/>@]+)(@[^/>]*)?$/)?.[1] ?? []),
    ),
  );
  return { name, eco: "npm", dir, manifest: path, deps, tool: j.packageManager, workspaces, overrides };
}

function gradleManifest(path: string, text: string, catalogs: Catalog[]): Raw | null {
  const deps: Raw["deps"] = [];
  const d0 = dirOf(path);
  const cat = catalogs
    .filter((c) => c.dir === "" || d0 === c.dir || d0.startsWith(c.dir + "/"))
    .sort((x, y) => y.dir.length - x.dir.length)[0];
  const understood = new Set<number>();
  const conf =
    "\\b(implementation|api|compileOnly|compileOnlyApi|runtimeOnly|kapt|annotationProcessor|[a-z]\\w*(?:Implementation|Api|CompileOnly|RuntimeOnly|AnnotationProcessor))\\b[\"']?\\s*\\(?\\s*(?:platform\\(\\s*)?";
  for (const m of text.matchAll(new RegExp(`${conf}libs\\.([\\w.]+)`, "g"))) {
    understood.add(m.index);
    const accessor = m[2].replace(/\.get$/, "");
    const refs = catalogRefs(cat, accessor);
    for (const lib of refs.length ? refs : [{ name: `libs.${accessor}`, version: undefined }])
      deps.push({ name: lib.name, spec: lib.version ?? "(set by the catalog or a BOM)", kind: gradleKind(m[1]) });
  }
  const target = `(?:project\\(\\s*["']:?([^"')]+)["']\\s*\\)|["']([^"':]+):([^"':]+)(?::([^"']+))?["'])`;
  for (const m of text.matchAll(new RegExp(conf + target, "g"))) {
    understood.add(m.index);
    const kind = gradleKind(m[1]);
    if (m[2]) deps.push({ name: `project:${m[2].split(":").pop()}`, spec: "project", kind });
    else deps.push({ name: `${m[3]}:${m[4]}`, spec: m[5] ?? "(set by a BOM)", kind });
  }
  // A production dependency written with a variable has no name we can know
  const calls = [...text.matchAll(new RegExp(`${conf}(?=[\\w"'])(?!project\\()`, "g"))];
  const dynamic = calls.some((m) => gradleKind(m[1]) !== "dev" && !understood.has(m.index));
  const d = dirOf(path);
  return { name: d === "" ? "(root)" : d.split("/").pop()!, eco: "gradle", dir: d, manifest: path, deps, dynamic };
}

// ---- Lockfiles: what depends on what outside ----
export type Lock = {
  ext: Map<string, Set<string>>;
  direct: Map<string, Set<string>> /* a package of this repository: external name@version */;
  locals?: Map<string, Listed>; // what is in the repository but not one of its packages, such as copies in vendor/. Same keys as ext
  members?: Set<string>; // the packages of this repository that this lockfile covers
  kinds?: Map<string, Map<string, Scope>>; // the same keys as direct: what for, when the lockfile says it
};
const isOut = (id: string) => id.startsWith("out:"); // a package outside the product
const addLocal = (L: Lock, x: Listed) => {
  const key = `${x.name}@${x.version}`;
  L.locals ??= new Map();
  L.locals.set(key, x);
  return key;
};
const addMember = (L: Lock, fp: string) => {
  L.members ??= new Set();
  L.members.add(fp);
};

// memberOf: the name of a crate to the id of a package of this repository
function cargoLock(text: string, memberOf: Map<string, string>, L: Lock) {
  type Crate = { name: string; version: string; source?: string; dependencies?: string[] };
  const pk = (parseToml(text) as { package?: Crate[] }).package ?? [];
  const byName = new Map<string, Crate[]>();
  for (const p of pk) byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  const idOf = (p: Crate) => (p.source ? undefined : memberOf.get(p.name));
  const isProduct = (p: Crate) => idOf(p) !== undefined && !isOut(idOf(p) ?? "");
  for (const p of pk) {
    const id = idOf(p);
    const from = `${p.name}@${p.version}`;
    if (id) addMember(L, id);
    if (!p.source && !isProduct(p)) addLocal(L, { name: p.name, version: p.version });
    for (const d of p.dependencies ?? []) {
      const [n, v] = d.split(" ");
      const same = byName.get(n) ?? [];
      const to = v ? same.find((q) => q.version === v) : same[0];
      if (!to || isProduct(to)) continue;
      if (id) addE(L.direct, id, `${to.name}@${to.version}`);
      if (!isProduct(p)) addE(L.ext, from, `${to.name}@${to.version}`);
    }
  }
}

export function pnpmLock(text: string, dirToFp: Map<string, string>, lockDir: string, L: Lock) {
  // pnpm 9 may put the dependencies of its own tools (configDependencies) first, as a separate document
  const docs = parseAllDocuments(text, { maxAliasCount: -1 }) as unknown as {
    toJS: (o?: object) => Record<string, any>;
    errors: Error[];
  }[];
  const all = (Array.isArray(docs) ? docs : [docs]).map((d) => d.toJS({ maxAliasCount: -1 }) ?? {});
  const error = (Array.isArray(docs) ? docs : [docs]).flatMap((d) => d.errors)[0];
  if (error) throw error; // yaml does not throw for a broken file: it returns what it could read
  const size = (d: Record<string, any>) =>
    Object.keys(d.importers ?? {}).length * 1e6 + Object.keys(d.packages ?? {}).length;
  const y = all.reduce((best, d) => (size(d) > size(best) ? d : best), all[0]); // the first document may be for pnpm itself, so take the largest
  const version = Number.parseFloat(String(y.lockfileVersion));
  // Removes the mark of the resolved peers: 1.0.0(react@17) since v6, 1.0.0_react@17 up to v5
  const strip = (v: string) => {
    const x = String(v).replace(/\(.*$/, "");
    return version >= 6 ? x : x.replace(/(^|\/)(\d[^_/]*)_.*$/, "$1$2");
  };
  // How keys are written depends on the version (/a/1.0.0, /a@1.0.0, a@1.0.0, a@https://...). All become name@version, as in the list
  const canon = new Map<string, string>();
  for (const [raw, body] of Object.entries<Record<string, any>>({ ...y.snapshots, ...y.packages })) {
    const p = pnpmPackage(strip(raw), body ?? {});
    canon.set(strip(raw), `${p.name}@${p.version}`);
  }
  // An alias ("string-width-cjs": "string-width@4.2.3", "npm:obug@1.0.2", "/real@1.0.0") becomes the real name@version
  const target = (n: string, v: string) => {
    const x = strip(v);
    for (const k of [`${n}@${x}`, `/${n}@${x}`, `/${n}/${x}`, x, `/${x}`]) {
      const hit = canon.get(k);
      if (hit) return hit;
    }
    const real = x.replace(/^(npm:|\/)/, "");
    return /^(@[^@/]+\/)?[^@\d][^@]*@./.test(real) ? real : `${n}@${real}`;
  };
  const importers = Object.entries<Record<string, any>>(y.importers ?? { ".": y }).map(
    ([imp, body]) => [join(lockDir, imp).replace(/^\.$/, ""), body] as const,
  );
  // link: points at a directory in the repository: one of its packages, or something like a copy in vendor/
  const linked = new Map<string, string>(); // key to directory
  const entry = (dir: string, n: string, v: string): string | null => {
    if (v.startsWith("workspace:")) return null;
    if (!v.startsWith("link:")) return target(n, v);
    const at = join(dir, v.slice(5)).replace(/^\.$/, "");
    const fp = dirToFp.get(at);
    if (fp && !isOut(fp)) return null;
    const key = addLocal(L, { name: n, version: "" });
    linked.set(key, at);
    return key;
  };
  for (const [dir, body] of importers) {
    const fp = dirToFp.get(dir);
    if (!fp) continue;
    addMember(L, fp);
    for (const sec of ["dependencies", "devDependencies", "optionalDependencies"])
      for (const [n, v] of Object.entries<any>(body[sec] ?? {})) {
        const key = entry(dir, n, String(typeof v === "object" ? v.version : v));
        if (key) addEntry(L, fp, key, sec === "devDependencies" ? "dev" : "prod");
      }
  }
  for (const [from, dir] of linked) {
    const body = importers.find(([d]) => d === dir)?.[1];
    for (const sec of ["dependencies", "optionalDependencies"])
      for (const [n, v] of Object.entries<any>(body?.[sec] ?? {})) {
        const key = entry(dir, n, String(typeof v === "object" ? v.version : v));
        if (key) addE(L.ext, from, key);
      }
  }
  for (const [k, body] of Object.entries<Record<string, any>>(y.snapshots ?? y.packages ?? {})) {
    const from = canon.get(strip(k)) ?? strip(k);
    for (const sec of ["dependencies", "optionalDependencies"])
      for (const [n, v] of Object.entries<string>(body?.[sec] ?? {})) {
        const key = entry(lockDir, n, String(v));
        if (key) addE(L.ext, from, key);
      }
  }
}

type NpmEntry = {
  name?: string;
  version?: string;
  link?: boolean;
  resolved?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
// Turns the form up to npm 6 (nested dependencies) into packages. It lacks what the root declares, which comes from the manifest
type NpmV1 = { version?: string; requires?: Record<string, string>; dependencies?: Record<string, NpmV1> };
function npmV1Packages(deps: Record<string, NpmV1> | undefined, root: Raw | undefined) {
  const names = (kind: Raw["deps"][number]["kind"]) =>
    Object.fromEntries((root?.deps ?? []).filter((d) => d.kind === kind).map((d) => [d.name, d.spec]));
  const pk: Record<string, NpmEntry> = {
    "": { dependencies: names("prod"), devDependencies: names("dev"), peerDependencies: names("peer") },
  };
  const visit = (ds: Record<string, NpmV1> | undefined, at: string) => {
    for (const [n, e] of Object.entries(ds ?? {})) {
      const path = `${at}node_modules/${n}`;
      const version = e.version && withoutSecrets(e.version);
      const alias = version?.match(/^npm:(.+)@([^@]+)$/);
      pk[path] = { name: alias?.[1], version: alias?.[2] ?? version, dependencies: e.requires };
      visit(e.dependencies, `${path}/`);
    }
  };
  visit(deps, "");
  return pk;
}

function packageLock(text: string, dirToFp: Map<string, string>, lockDir: string, L: Lock, raws: Raw[]) {
  const lock = JSON.parse(text);
  const pk: Record<string, NpmEntry> =
    lock.packages ??
    npmV1Packages(
      lock.dependencies,
      raws.find((r) => r.eco === "npm" && r.dir === lockDir),
    );
  const resolve = (from: string, name: string) => {
    let cur = from;
    for (;;) {
      const cand = `${cur ? cur + "/" : ""}node_modules/${name}`;
      if (pk[cand]) return cand;
      if (!cur) return null;
      const i = cur.lastIndexOf("/node_modules/");
      cur = i >= 0 ? cur.slice(0, i) : "";
    }
  };
  const isExt = (k: string) => k.includes("node_modules/");
  const nameIn = (k: string) => k.slice(k.lastIndexOf("node_modules/") + 13);
  // The target of a link (node_modules/foo to vendor/foo) goes by the name of the link
  const linkName = new Map(
    Object.entries(pk).flatMap(([k, e]) => (e.link && e.resolved ? [[e.resolved, nameIn(k)]] : [])),
  );
  const memberAt = (dir: string) => dirToFp.get(join(lockDir, dir).replace(/^\.$/, "")); // ../ can point outside
  const isProduct = (dir: string) => memberAt(dir) !== undefined && !isOut(memberAt(dir) ?? "");
  const nodeOf = (k: string): Listed => ({
    name: pk[k]?.name ?? (isExt(k) ? nameIn(k) : (linkName.get(k) ?? k.slice(k.lastIndexOf("/") + 1))),
    version: pk[k]?.version ?? "",
  });
  const id = (k: string) => `${nodeOf(k).name}@${nodeOf(k).version}`;
  const target = (from: string, name: string): string | null => {
    const t = resolve(from, name);
    if (!t) return null;
    if (!pk[t].link) return id(t);
    const dir = pk[t].resolved;
    return dir === undefined || isProduct(dir) ? null : addLocal(L, nodeOf(dir));
  };
  for (const [k, e] of Object.entries(pk)) {
    if (e.link) continue;
    const member = isExt(k) ? undefined : memberAt(k);
    if (member) addMember(L, member);
    if (!member && k === "") continue;
    const dev = member ? (e.devDependencies ?? {}) : {};
    // An optional peer is used when it is there. npm keeps it with --omit=dev even if it is also a dev dependency (devOptional)
    const own = { ...e.peerDependencies, ...e.optionalDependencies, ...e.dependencies };
    for (const n of new Set([...Object.keys(own), ...Object.keys(dev)])) {
      const t = target(k, n);
      if (!t) continue;
      // Libraries declare one thing as peer and as dev. What this repository installs is the dev one, and npm sees it the same way
      const onlyDev = n in dev && !(n in (e.dependencies ?? {})) && !(n in (e.optionalDependencies ?? {}));
      if (member) addEntry(L, member, t, onlyDev ? "dev" : "prod");
      if (!isProduct(k) && n in own) addE(L.ext, id(k), t);
    }
  }
}

// Whether a directory matches the globs in workspaces of package.json, such as packages/*
function inWorkspaces(globs: string[], dir: string): boolean {
  const matches = (glob: string) => {
    const re = glob
      .replace(/^\.\//, "")
      .replace(/\/$/, "")
      .replace(/[.+^$()|[\]\\]/g, "\\$&")
      .replace(/\{([^}]*)\}/g, (_, x: string) => `(${x.replaceAll(",", "|")})`)
      .replace(/\*\*\/?|\*/g, (x) => (x === "*" ? "[^/]*" : ".*"));
    return new RegExp(`^${re}$`).test(dir);
  };
  return (
    globs.some((g) => !g.startsWith("!") && matches(g)) && !globs.some((g) => g.startsWith("!") && matches(g.slice(1)))
  );
}

// yarn.lock: v1 (its own format) and berry (YAML)
// outside: workspaces outside the product. Their names do not count as packages of the repository
export function yarnLock(
  text: string,
  raws: Raw[],
  fpIds: Map<Raw, string>,
  L: Lock,
  lockDir = "",
  outside: Raw[] = [],
) {
  const bySpec = new Map<string, string>(); // "name@range" → "name@version"
  const memberDirs = new Set<string>(); // berry lists the workspaces too, v1 does not
  const workspaceIds = new Map<string, Listed>();
  const copied = new Set<string>(); // copied by file:. Even for a package of this repository, what it depends on is only listed here
  const deps = new Map<string, Record<string, string>>();
  if (text.includes("__metadata:")) {
    const y = parseYaml(text) as Record<string, any>;
    for (const [k, v] of Object.entries<any>(y)) {
      if (k === "__metadata" || !v?.version) continue;
      // The key can be an alias. The real name is in the resolution ("a@npm:1.0.0")
      const real = v.resolution?.slice(0, v.resolution.indexOf("@", 1));
      const n1 = k.split(", ")[0].replace(/@(npm:|workspace:|patch:|portal:|link:).*$/, "");
      const name = real ?? (n1.startsWith("@") && !n1.slice(1).includes("@") ? n1 : n1.replace(/@[^@]*$/, "")); // without the protocol, a scoped name (@scope/pkg) is complete
      const id = `${name}@${v.version}`;
      const at = v.resolution?.match(/@workspace:(.*)$/)?.[1];
      if (at) {
        memberDirs.add([lockDir, at === "." ? "" : at].filter(Boolean).join("/"));
        workspaceIds.set(id, { name, version: String(v.version) });
      }
      if (/@file:/.test(k)) copied.add(id);
      // The key of file: also says from where it was pointed at (::locator=...)
      for (const s of k.split(", ")) bySpec.set(s.replace("@npm:", "@").replace(/(@file:.*?)::locator=.*$/, "$1"), id);
      deps.set(id, v.dependencies ?? {});
    }
  } else {
    let cur: string[] = [],
      id = "",
      inDeps = false;
    for (const line of text.split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      if (!line.startsWith(" ")) {
        cur = line
          .replace(/:$/, "")
          .split(", ")
          .map((s) => s.replace(/^"|"$/g, ""));
        id = "";
        inDeps = false;
        continue;
      }
      const m = line.match(/^ {2}(\w+)\s+"?([^"]*)"?$/);
      if (m && m[1] === "version") {
        const alias = cur[0].match(/^@?[^@]+@npm:(@?[^@]+)@/); // the real name in "b@npm:a@1.0.0" is a
        const name = alias?.[1] ?? cur[0].slice(0, cur[0].indexOf("@", 1));
        id = `${name}@${m[2]}`;
        for (const s of cur) bySpec.set(s, id);
        if (cur.some((s) => s.includes("@file:"))) copied.add(id);
        deps.set(id, {});
        continue;
      }
      if (/^ {2}(dependencies|optionalDependencies):$/.test(line)) {
        inDeps = true;
        continue;
      }
      if (/^ {2}\S/.test(line)) {
        inDeps = false;
        continue;
      }
      const d = line.match(/^ {4}"?([^"\s]+)"?\s+"?([^"]*)"?$/);
      if (inDeps && d && id) deps.get(id)![d[1]] = d[2];
    }
  }
  // berry (yarn 4) writes the dependencies as "npm:2.1.2", so look them up without the protocol as well
  const lookup = (n: string, r: string) =>
    bySpec.get(`${n}@${r}`) ?? bySpec.get(`${n}@${r.replace(/^npm:/, "")}`) ?? bySpec.get(`${n}@npm:${r}`);
  // With resolutions the original range is not in the lockfile. There is no telling which entry it became, so link all of that name
  const byName = new Map<string, string[]>();
  for (const id of deps.keys()) {
    const name = id.slice(0, id.indexOf("@", 1));
    byName.set(name, [...(byName.get(name) ?? []), id]);
  }
  const lookupAll = (n: string, r: string): string[] => {
    const hit = lookup(n, r);
    return hit ? [hit] : (byName.get(r.match(/^npm:(@?[^@]+)@/)?.[1] ?? n) ?? []);
  };
  const underLock = (dir: string) => !lockDir || dir === lockDir || dir.startsWith(`${lockDir}/`); // a lockfile only resolves the packages at or below its own place
  // Whether this lockfile covers the package. undefined: nothing to tell by
  const globs = raws.find((r) => r.eco === "npm" && r.dir === lockDir)?.workspaces;
  const isMember = (dir: string): boolean | undefined => {
    if (memberDirs.size) return memberDirs.has(dir);
    if (dir === lockDir) return true;
    return globs && inWorkspaces(globs, lockDir ? dir.slice(lockDir.length + 1) : dir);
  };
  const isProduct = (name: string) => raws.some((r) => r.eco === "npm" && r.name === name);
  // v1 does not list what workspaces depend on among themselves. For those outside the product (vendor/), use the manifests
  const viaWorkspace = (name: string): string | undefined => {
    const r = outside.find((x) => x.eco === "npm" && x.name === name && isMember(x.dir));
    if (!r || memberDirs.size) return undefined;
    const key = `${name}@`;
    if (L.locals?.has(key)) return key;
    addLocal(L, { name, version: "" });
    for (const d of r.deps) {
      const t = d.kind === "dev" || isProduct(d.name) ? undefined : (lookup(d.name, d.spec) ?? viaWorkspace(d.name));
      if (t) addE(L.ext, key, t);
    }
    return key;
  };
  for (const [id, ds] of deps)
    for (const [n, r] of Object.entries(ds))
      for (const t of lookupAll(n, r)) if (!(workspaceIds.has(t) && isProduct(n))) addE(L.ext, id, t);
  for (const raw of [...raws, ...outside]) {
    if (raw.eco !== "npm" || !underLock(raw.dir)) continue;
    const member = isMember(raw.dir);
    if (member === false || (member === undefined && outside.includes(raw))) continue;
    const id = fpIds.get(raw) ?? raw.name;
    if (member) addMember(L, id);
    for (const d of raw.deps) {
      const found = lookup(d.name, d.spec);
      if (isProduct(d.name) && !(found && copied.has(found))) continue;
      const kinds = raw.deps.filter((x) => x.name === d.name).map((x) => x.kind);
      const workspace = found ? undefined : viaWorkspace(d.name);
      // A peer may be missing from the lockfile when nobody installs it, so do not link it to another version
      const others = kinds.every((k) => k === "peer") ? [] : lookupAll(d.name, d.spec);
      for (const t of found ? [found] : workspace ? [workspace] : others)
        addEntry(L, id, t, kinds.includes("dev") && !kinds.includes("prod") ? "dev" : "prod");
    }
  }
  for (const [key, x] of workspaceIds)
    if (!isProduct(x.name)) addLocal(L, { ...x, version: key.slice(x.name.length + 1) });
}

const lockEco = (path: string): ExtEco =>
  path.endsWith("Cargo.lock")
    ? "cargo"
    : /(uv|poetry)\.lock$/.test(path)
      ? "pypi"
      : path.endsWith("gradle.lockfile")
        ? "maven"
        : "npm";
const EXT_ECO: Record<Eco, ExtEco> = {
  cargo: "cargo",
  npm: "npm",
  maven: "maven",
  gradle: "maven",
  go: "golang",
  pypi: "pypi",
};
// Manifests that declare dependencies but could not be read
function unreadManifestEco({ path, why }: Unread): ExtEco | undefined {
  const file = path.slice(path.lastIndexOf("/") + 1);
  if (/^(setup\.(py|cfg)|Pipfile(\.lock)?)$/.test(file) || why === "partly-read") return "pypi";
  // Other tools that install from the Maven repositories
  if (/^(build\.gradle(\.kts)?|gradle\.lockfile|build\.sbt|ivy\.xml|project\.clj|deps\.edn)$/.test(file))
    return "maven";
  if (why !== "broken" && why !== "not-in-clone") return undefined;
  if (file === "package.json") return "npm";
  if (file === "Cargo.toml") return "cargo";
  if (file === "pyproject.toml" || file.endsWith(".txt")) return "pypi";
  return /^(pom\.xml|build\.gradle(\.kts)?|libs\.versions\.toml)$/.test(file) ? "maven" : undefined;
}
// One name declared several times: prod > unknown > dev. Both peer and dev is a habit of libraries, and dev is what is installed
function mergeKinds(kinds: Set<Kind>): Scope {
  if (kinds.has("prod") || kinds.has("build")) return "prod";
  return kinds.has("unknown") ? "unknown" : kinds.has("dev") ? "dev" : "prod";
}
// The declarations of a manifest with their real names, and the versions they decide by themselves. Paths in the repository are not external
function declaredOf(r: Raw, direct: Pkg["direct"]): Declared[] {
  const out = new Map<string, Declared & { kinds: Set<Kind> }>();
  for (const d of direct) {
    if (/^(path|file|link|portal|workspace):/.test(d.spec)) continue;
    // "npm:real@^1" is an alias, "npm:^1" (Yarn) only a range
    const npm = r.eco === "npm" ? d.spec.match(/^npm:(.*)$/)?.[1] : undefined;
    const alias = npm?.match(/^(@[^@]+|[^@\s^~<>=*|]+(?=@)|[a-z_][^@\s^~<>=*|]*)(?:@(.*))?$/i);
    const name = alias?.[1] ?? d.name;
    const spec = alias ? (alias[2] ?? "") : (npm ?? d.spec);
    // For Cargo "1.0.0" is a range (^1.0.0), so the declaration does not decide the version
    const exact =
      r.eco === "npm" ? /^\d+\.\d+\.\d+([-+][\w.+-]+)?$/ : r.eco === "cargo" ? /^$(?!)/ : /^v?\d[\w.!+-]*(?<!\+)$/;
    const version = exact.test(spec) ? spec : null;
    const key = `${name}@${spec}`;
    const e = out.get(key) ?? {
      name,
      eco: EXT_ECO[r.eco],
      version,
      spec: version || !spec || spec.startsWith("(") || spec === "workspace" ? null : spec,
      scope: "prod" as Scope,
      peer: false,
      kinds: new Set<Kind>(),
    };
    e.kinds.add(d.kind);
    out.set(key, e);
  }
  return [...out.values()].map(({ kinds, ...e }) => ({
    ...e,
    scope: r.eco === "go" ? "unknown" : mergeKinds(kinds),
    peer: kinds.size === 1 && kinds.has("peer"),
  }));
}

// The packages covered by a lockfile that is not read. members: the directories written in it
type Covered = { eco: ExtEco; dir: string; members?: Set<string>; below?: boolean };
// The keys of importers in pnpm-lock.yaml, read only to know which packages it is for
function pnpmMembers(lock: string, text: string): Set<string> {
  // A document for the tools may come first
  const sections = [...text.matchAll(/^importers:\n((?:[ \t].*\n|\n)*)/gm)].map((m) => m[1]).join("\n");
  const keys = [...sections.matchAll(/^ {2}(?! )['"]?([^'"\n]+?)['"]?:\s*(?:\{.*\})?$/gm)].map((m) => m[1]);
  return new Set(keys.map((k) => join(dirOf(lock), k).replace(/^\.$/, "")));
}
// A file that declares no dependencies does not matter for the answer, such as a pyproject.toml that only configures tools
function declares(path: string, text: string): boolean {
  try {
    if (path.endsWith("pyproject.toml")) {
      const p = pyprojectManifest(path, text);
      // Dependencies in the section of a tool we do not know (PDM, Hatch) have no names we can read
      return (
        !!p?.deps.length || !!p?.dynamic || /^\[.*dependencies.*\]|dependencies"?\s*=\s*[[{]\s*[^\]}\s]/m.test(text)
      );
    }
    if (path.endsWith("go.mod")) return parseGoMod(path, text)?.requires.length !== 0;
    if (/(uv|poetry)\.lock$/.test(path)) return inventory(path.slice(path.lastIndexOf("/") + 1), text).length > 0;
    if (!path.endsWith(".txt")) return true;
    const { pkg, partly, includes } = requirementsManifest(path, text);
    return pkg !== null || partly || includes.length > 0;
  } catch {
    return true;
  }
}

// source: head is the commit HEAD points at; worktree is the files on disk, with changes and new files that are not ignored
// everyFormat: also read the formats that are not supported yet (NOT_YET in unread.mts). Only the tests of those readers use it
// ref: a tag, branch or commit. Read like head, without checking it out
export function analyze(
  repo: string,
  opts: { source?: "head" | "worktree"; ref?: string; everyFormat?: boolean } = {},
): Analysis {
  const source = opts.ref === undefined && opts.source === "worktree" ? "worktree" : "commit";
  const commit = commitOf(repo, opts.ref ?? "HEAD");
  if (!commit && source === "commit") throw new Error(`No such tag or commit: ${opts.ref ?? "HEAD"}`);
  const tree =
    source === "commit"
      ? listTree(repo, commit)
          .split("\0")
          .filter(Boolean)
          .map((l) => {
            const [meta, path] = l.split("\t");
            return { path, oid: meta.split(" ")[2] };
          })
      : git(repo, ["ls-files", "-co", "--exclude-standard", "-z"])
          .split("\0")
          .filter(Boolean)
          .filter((p) => existsSync(joinNative(repo, p)))
          .map((path) => ({ path, oid: "" }));
  const facts: Analysis["facts"] = {};
  const readBlobs = (r: string, entries: { path: string; oid: string }[]) =>
    source === "commit"
      ? readGitBlobs(r, entries)
      : new Map(
          entries.flatMap((e) => {
            try {
              return [[e.path, readFileSync(joinNative(r, e.path), "utf8")] as const];
            } catch {
              return []; // the difference from want shows what could not be read
            }
          }),
        );
  const ecosystemsSeen = new Set<string>();
  for (const e of tree) {
    const m = e.path.match(MANIFEST);
    if (m && !NOT_PRODUCT.test(e.path)) ecosystemsSeen.add(m[2]);
  }
  const isList = (path: string) =>
    !IGNORED.test(path) &&
    (/(^|\/)(Cargo\.toml|package\.json|pom\.xml|build\.gradle(\.kts)?|go\.mod|pyproject\.toml|setup\.cfg|[^/]*requirements[^/]*\.txt|requirements\/[^/]+\.txt|libs\.versions\.toml)$/.test(
      path,
    ) ||
      path === ".gitmodules" ||
      LOCK.test(path));
  const want = tree.filter((e) => isList(e.path));
  // First make line ends and BOM the same, so that they cannot hide anything
  const readable = new Map(
    [...readBlobs(repo, want)].map(([p, t]) => [p, t.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n")]),
  );
  const skipped: Analysis["skipped"] = [];
  const unread: Analysis["unread"] = [];
  const cannotRead = (path: string, why: Unread["why"], run: string | null = null) =>
    unread.push({ path, why, run, outside: NOT_PRODUCT.test(`${path}/`) });
  for (const e of want)
    if (!readable.has(e.path)) {
      if (source === "commit") cannotRead(e.path, "not-in-clone", showCommand(commit, e.path));
      else cannotRead(e.path, "broken");
    }
  // Not in UTF-8, such as UTF-16
  for (const [path, text] of readable) {
    if (!text.includes("\0")) continue;
    cannotRead(path, "broken");
    readable.delete(path);
  }
  for (const [path, text] of readable) {
    if (!path.endsWith(".gitmodules")) continue;
    for (const m of text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) cannotRead(m[1], "submodule", submoduleCommand(m[1]));
    readable.delete(path);
  }
  for (const [path, text] of readable) {
    if (!path.endsWith("setup.cfg")) continue;
    if (/^\s*install_requires\s*=|^\[options\.extras_require\]/m.test(text)) cannotRead(path, "unsupported");
    readable.delete(path);
  }
  const covered: Covered[] = [];
  const isPom = (path: string) => {
    try {
      return parsePom(path, readable.get(path) ?? "") !== null;
    } catch {
      return false;
    }
  };
  if (!opts.everyFormat)
    for (const [path, text] of [...readable]) {
      const u = notYet(path);
      if (!u && !path.endsWith("libs.versions.toml")) continue;
      readable.delete(path);
      if (!u || !declares(path, text)) continue;
      if (/gradle/.test(path.slice(path.lastIndexOf("/") + 1)) && isPom(join(dirOf(path), "pom.xml"))) continue; // Maven wins
      cannotRead(path, "unsupported", inDir(dirOf(path), u.run(text)));
      const members = path.endsWith("pnpm-lock.yaml") ? pnpmMembers(path, text) : undefined;
      if (u.eco) covered.push({ eco: u.eco, dir: dirOf(path), members });
    }
  const blobs = new Map([...readable].filter(([path]) => !NOT_PRODUCT.test(path)));
  const outBlobs = new Map([...readable].filter(([path]) => NOT_PRODUCT.test(path)));
  const cargoRenames: CargoRenames = new Map();
  const goOf = new Map<Raw, GoMod>();
  const poms: Pom[] = [];
  const readManifests = (blobs: Map<string, string>): Raw[] => {
    const raws: Raw[] = [];
    // First the index of parent poms and the Gradle catalogs, because others refer to them
    const own: Pom[] = [],
      catalogs: Catalog[] = [];
    for (const [path, text] of blobs) {
      try {
        if (path.endsWith("pom.xml")) {
          const p = parsePom(path, text);
          if (p) {
            own.push(p);
            poms.push(p);
          }
        } else if (path.endsWith("libs.versions.toml")) catalogs.push(parseCatalog(path, text));
      } catch (e) {
        skipped.push({ path, why: String((e as Error).message).slice(0, 120) });
        cannotRead(path, "broken");
      }
    }
    for (const [path, text] of blobs) {
      if (LOCK.test(path) || path.endsWith("pom.xml") || path.endsWith("libs.versions.toml")) continue;
      try {
        let r: Raw | null = null;
        if (path.endsWith("Cargo.toml")) r = cargoManifest(path, text, cargoRenames);
        else if (path.endsWith("package.json")) r = npmManifest(path, text);
        else if (path.endsWith("go.mod")) {
          const gm = parseGoMod(path, text);
          if (gm) {
            r = {
              name: gm.module,
              eco: "go",
              dir: gm.dir,
              manifest: path,
              deps: gm.requires
                .filter((q) => gm.goMinor < 17 || !q.indirect)
                .map((q) => ({ name: q.path, spec: q.version, kind: "prod" as const })),
            };
            goOf.set(r, gm);
          }
        } else if (path.endsWith("pyproject.toml")) r = pyprojectManifest(path, text);
        else if (path.endsWith(".txt")) {
          const { pkg, partly, includes } = requirementsManifest(path, text);
          r = pkg;
          if (partly || includes.some((f) => !readable.has(join(dirOf(path), f)))) cannotRead(path, "partly-read");
        } else r = gradleManifest(path, text, catalogs);
        if (r) raws.push(r);
      } catch (e) {
        skipped.push({ path, why: String((e as Error).message).slice(0, 120) });
        cannotRead(path, "broken");
      }
    }
    // { workspace = true } gets its real name from the table of the nearest root. The lockfile has the real name
    for (const r of raws) {
      if (r.eco !== "cargo") continue;
      const root = [...cargoRenames.keys()]
        .filter((d) => d === "" || r.dir === d || r.dir.startsWith(`${d}/`))
        .sort((x, y) => y.length - x.length)[0];
      for (const d of r.deps) if (d.spec === "workspace") d.name = cargoRenames.get(root)?.get(d.name) ?? d.name;
    }
    for (const p of own) raws.push(mavenManifest(p, poms));
    return raws;
  };
  const raws = readManifests(blobs);
  const outRaws = readManifests(outBlobs);
  // When Maven and Gradle are in one directory (spring-petclinic), Maven wins
  const mavenDirs = new Set(raws.filter((r) => r.eco === "maven").map((r) => r.dir));
  const pkgsRaw = raws.filter((r) => !(r.eco === "gradle" && mavenDirs.has(r.dir)));
  for (const r of raws)
    if (!pkgsRaw.includes(r)) skipped.push({ path: r.manifest, why: "the pom.xml in the same directory is used" });
  // A root package.json that only holds workspaces, without a name and dependencies, does not count
  const idOf = new Map<Raw, string>();
  const used = new Set<string>();
  for (const r of pkgsRaw) {
    let id = `${r.eco}:${r.name}`;
    if (used.has(id)) id = `${id}#${r.dir}`;
    used.add(id);
    idOf.set(r, id);
  }
  const byName = new Map<string, Raw[]>();
  for (const r of pkgsRaw)
    byName.set(`${r.eco === "gradle" ? "gradle" : r.eco}:${r.name}`, [...(byName.get(`${r.eco}:${r.name}`) ?? []), r]);
  // Every file belongs to the deepest package directory it is in
  const dirs = [...new Set(pkgsRaw.map((r) => r.dir))].sort((a, b) => b.length - a.length);
  const filesIn = new Map<string, number>();
  for (const e of tree) {
    const d = dirs.find((d) => d === "" || e.path.startsWith(d + "/"));
    if (d !== undefined) filesIn.set(d, (filesIn.get(d) ?? 0) + 1);
  }
  const pkgs: Pkg[] = pkgsRaw.map((r) => {
    const internal: Pkg["internal"] = [],
      direct: Pkg["direct"] = [];
    for (const d of r.deps) {
      const key =
        r.eco === "maven"
          ? `maven:${d.name.split(":").pop()}`
          : r.eco === "gradle" && d.name.startsWith("project:")
            ? `gradle:${d.name.slice(8)}`
            : `${r.eco}:${d.name}`;
      const hit = byName.get(key)?.find((x) => r.eco !== "maven" || d.name.endsWith(`:${x.name}`) || d.name === x.name);
      if (hit && hit !== r) internal.push({ to: idOf.get(hit)!, kind: d.kind });
      else if (!hit) direct.push(d);
    }
    return {
      id: idOf.get(r)!,
      name: r.name,
      eco: r.eco,
      dir: r.dir,
      manifest: r.manifest,
      files: filesIn.get(r.dir) ?? 0,
      direct,
      internal,
      locked: false,
      declared: declaredOf(r, direct),
      lockCommand: null,
    };
  });
  // Lockfiles
  const L: Lock = { ext: new Map(), direct: new Map() };
  const kinds = new Map<string, Map<string, Scope>>();
  const lockedBy = new Map<string, string>(); // a package of this repository to the lockfile that covers it
  const extEco: Analysis["extEco"] = {};
  // Packages outside the product may share the lockfile of the root. Their own ids tell where something came in
  const outId = (r: Raw) => `out:${r.manifest}`;
  const outById = new Map(outRaws.map((r) => [outId(r), r]));
  const members = [
    ...pkgs.map(({ id, name, eco, dir, manifest }) => ({ id, name, eco, dir, manifest })),
    ...outRaws.map((r) => ({ id: outId(r), name: r.name, eco: r.eco, dir: r.dir, manifest: r.manifest })),
  ];
  const outside: Analysis["outside"] = [];
  const dirToFp = new Map(members.filter((p) => p.eco === "npm").map((p) => [p.dir, p.id]));
  // Lockfiles that do not say what a package is for (Cargo, Python, Gradle) are matched by name with what the manifests declare
  const declaredScope = (id: string, key: string): Scope => {
    const name = key.slice(0, key.indexOf("@", 1));
    const ds = pkgs.find((p) => p.id === id)?.direct.filter((d) => d.name === name) ?? [];
    if (!ds.length) return "unknown";
    return mergeKinds(new Set(ds.map((d) => d.kind)));
  };
  const cargoLockDirs = [...readable.keys()].filter((p) => p.endsWith("Cargo.lock")).map(dirOf);
  const cargoLockDirOf = (dir: string) =>
    cargoLockDirs
      .filter((d) => d === "" || dir === d || dir.startsWith(`${d}/`))
      .sort((x, y) => y.length - x.length)[0];
  // Among what the lockfile says it copied from a directory, the packages of this repository themselves. They are not external
  const isOwnCopy = (lock: string, x: Listed) => {
    if (x.dir === undefined) return false;
    const eco = lockEco(lock);
    // Cargo does not write the place. Crates outside the product that the product relies on are added from locals below
    if (eco === "cargo") return members.some((m) => m.eco === "cargo" && m.name === x.name);
    const id = eco === "npm" ? dirToFp.get(join(dirOf(lock), x.dir).replace(/^\.$/, "")) : undefined;
    return (id !== undefined && !isOut(id)) || pkgs.some((p) => EXT_ECO[p.eco] === eco && p.name === x.name);
  };
  const locks: Analysis["locks"] = [];
  const listed: Analysis["inventory"] = [];
  for (const [path, text] of blobs) {
    if (!LOCK.test(path)) continue;
    const kind = path.split("/").pop()!;
    try {
      assertLockfile(kind, text);
      const found = inventory(kind, text).filter((x) => !isOwnCopy(path, x));
      // Read one lockfile at a time, note the ecosystem of what is in it, then put them together
      const LL: Lock = { ext: new Map(), direct: new Map() };
      if (kind === "Cargo.lock") {
        // Another workspace may have a crate of the same name, so what this lockfile covers comes first
        const crates = members.filter((x) => x.eco === "cargo");
        const mine = crates.filter((x) => cargoLockDirOf(x.dir) === dirOf(path));
        cargoLock(text, new Map([...crates.reverse(), ...mine.reverse()].map((x) => [x.name, x.id])), LL);
      } else if (kind === "pnpm-lock.yaml") pnpmLock(text, dirToFp, dirOf(path), LL);
      else if (kind === "package-lock.json") packageLock(text, dirToFp, dirOf(path), LL, pkgsRaw);
      else if (kind === "uv.lock") {
        const projects = [...members].reverse().filter((p) => p.manifest.endsWith("pyproject.toml")); // for the same name, the product wins
        const root = projects.find((p) => p.dir === dirOf(path) && !isOut(p.id));
        uvLock(text, new Map(projects.map((p) => [pyName(p.name), p.id])), LL, root?.id);
      } else if (kind === "poetry.lock") {
        const p = pkgs.find((x) => x.manifest.endsWith("pyproject.toml") && x.dir === dirOf(path));
        if (p) addMember(LL, p.id);
        poetryLock(text, p?.id, p ? [...new Set(p.direct.map((d) => d.name))] : [], LL);
      } else if (kind === "gradle.lockfile") {
        const p = pkgs.find((x) => (x.eco === "gradle" || x.eco === "maven") && x.dir === dirOf(path));
        if (p) addMember(LL, p.id);
        if (p) {
          const production = locksProduction(text);
          const written = p.direct.map((d) => ({ name: d.name, scope: mergeKinds(new Set([d.kind])) }));
          for (const e of gradleLockfile(text)) {
            const key = `${e.name}@${e.version}`;
            const scope = gradleScope(e.confs, production);
            addEntry(LL, p.id, key, scope);
            // Declared in a production configuration, it is for production even if only the test part is locked
            for (const d of written) if (d.name === e.name) addEntry(LL, p.id, key, d.scope);
            if (!p.direct.some((d) => d.name === e.name))
              p.direct.push({
                name: e.name,
                spec: e.version,
                kind: scope,
              });
          }
        }
      } else {
        const ids = new Map([...idOf, ...outRaws.map((r) => [r, outId(r)] as const)]);
        yarnLock(text, pkgsRaw, ids, LL, dirOf(path), outRaws);
      }
      const eco = lockEco(kind);
      // Two lockfiles can resolve the children of the same name@version differently. The number of the lockfile in the key keeps them apart
      const tag = (k: string) => `L${locks.length}::${k}`;
      for (const id of LL.members ?? []) lockedBy.set(id, path);
      // What only something outside the product reaches moves from the list of the product to outside
      const reach = (ids: string[]) => {
        const seen = new Set(ids.flatMap((id) => [...(LL.direct.get(id) ?? [])]));
        for (const x of seen) for (const y of LL.ext.get(x) ?? []) seen.add(y);
        return seen;
      };
      const outIds = [...LL.direct.keys()].filter((id) => outById.has(id));
      const inProduct = reach([...LL.direct.keys()].filter((id) => !outById.has(id)));
      const moved = new Set<string>();
      const names = new Map(found.map((x) => [`${x.name}@${x.version}`, x]));
      for (const id of outIds) {
        for (const k of reach([id])) {
          const x = names.get(k);
          if (x)
            outside.push({
              name: x.name,
              version: x.version || null,
              eco,
              spec: null,
              path: `${path} (${outById.get(id)?.dir})`,
            });
          if (!inProduct.has(k)) moved.add(k);
        }
        LL.direct.delete(id);
      }
      for (const [k, vs] of LL.ext) {
        if (moved.has(k)) continue;
        extEco[tag(k)] = eco;
        for (const t of vs) {
          extEco[tag(t)] = eco;
          addE(L.ext, tag(k), tag(t));
        }
      }
      for (const [k, vs] of LL.direct)
        for (const t of vs) {
          extEco[tag(t)] = eco;
          addE(L.direct, k, tag(t));
          setKind(kinds, k, tag(t), LL.kinds?.get(k)?.get(t) ?? declaredScope(k, t));
          // The lockfile may be old, and the manifest may have moved it to production since
          const name = t.slice(0, t.indexOf("@", 1));
          const p = eco === "maven" ? undefined : pkgs.find((x) => x.id === k);
          for (const d of p?.declared ?? []) if (d.name === name && !d.peer) setKind(kinds, k, tag(t), d.scope);
        }
      // What is in the repository, such as a copy in vendor/, and the product relies on. The lockfile lists it, so the inventory does too
      for (const [k, x] of LL.locals ?? []) if (inProduct.has(k) && !names.has(k)) found.push(x);
      for (const x of found) {
        if (moved.has(`${x.name}@${x.version}`)) continue;
        const key = tag(`${x.name}@${x.version}`);
        extEco[key] = eco;
        listed.push({ key, eco, lock: path });
        if (x.facts) facts[key] = facts[key] ? mergeFacts(facts[key], x.facts) : x.facts;
      }
      locks.push({ path, kind, ok: true });
    } catch (e) {
      locks.push({ path, kind, ok: false, note: String((e as Error).message).slice(0, 160) });
      cannotRead(path, "broken");
    }
  }
  const outLocks = [...outBlobs].filter(([path]) => LOCK.test(path));
  for (const [path, text] of outLocks) {
    const kind = path.slice(path.lastIndexOf("/") + 1);
    try {
      assertLockfile(kind, text);
      for (const x of inventory(kind, text))
        if (!isOwnCopy(path, x))
          outside.push({ name: x.name, version: x.version || null, eco: lockEco(kind), spec: null, path });
    } catch {
      cannotRead(path, "broken");
    }
  }
  const above = (dir: string, d: string) => d === "" || dir === d || dir.startsWith(`${d}/`);
  const isCovered = (r: Raw) =>
    covered.some((c) => {
      if (c.eco !== EXT_ECO[r.eco] || !above(r.dir, c.dir)) return false;
      if (c.below || c.eco !== "npm" || r.dir === c.dir) return true;
      if (c.members) return c.members.has(r.dir);
      const root = [...raws, ...outRaws].find((x) => x.eco === "npm" && x.dir === c.dir);
      return inWorkspaces(root?.workspaces ?? [], c.dir ? r.dir.slice(c.dir.length + 1) : r.dir);
    });
  // A lockfile that is not read, or overrides, decide the version. The declared one then says no more than a range
  const unpin = (r: Raw, d: Declared) => {
    if (r.eco !== "npm" || !d.version) return;
    const replaced = [...raws, ...outRaws].some((x) => x.overrides?.has(d.name) && above(r.dir, x.dir));
    if (!replaced && !isCovered(r)) return;
    d.spec = d.version;
    d.version = null;
  };
  for (const r of outRaws) {
    const eco = EXT_ECO[r.eco];
    const hasLock = outLocks.some(([l]) => lockEco(l) === eco && above(r.dir, dirOf(l)));
    if (hasLock || lockedBy.has(outId(r))) continue;
    const gm = goOf.get(r);
    const deps: Raw["deps"] =
      gm?.requires
        .flatMap((q) => goListed(gm, q))
        .map((x) => ({ name: x.name, spec: x.version, kind: "prod" as const })) ?? r.deps;
    for (const d of declaredOf(r, deps)) {
      unpin(r, d);
      outside.push({ name: d.name, eco, version: d.version, spec: d.spec, path: r.manifest });
    }
  }
  const goModules = new Set([...goOf].filter(([r]) => pkgsRaw.includes(r)).map(([, g]) => g.module));
  for (const [raw, gm] of goOf) {
    if (!pkgsRaw.includes(raw)) continue;
    if (gm.goMinor < 17) {
      locks.push({
        path: gm.manifest,
        kind: "go.mod",
        ok: false,
        note: "before go 1.17, go.mod does not list the indirect dependencies",
      });
      cannotRead(gm.manifest, "partial-lockfile", inDir(gm.dir, lockCommand("go")));
      continue;
    }
    const tag = (k: string) => `L${locks.length}::${k}`;
    for (const q of gm.requires) {
      if (goModules.has(q.path)) continue; // a module of this repository
      const keys = goListed(gm, q).map((x) => tag(`${x.name}@${x.version}`));
      for (const key of keys) {
        extEco[key] = "golang";
        listed.push({ key, eco: "golang", lock: gm.manifest });
      }
      const [key, real] = keys;
      if (real) addE(L.ext, key, real);
      if (q.indirect) continue; // go.mod does not say who brought it in
      addE(L.direct, idOf.get(raw)!, key);
      setKind(kinds, idOf.get(raw)!, key, "unknown"); // go.mod does not say what is only for tests
    }
    locks.push({
      path: gm.manifest,
      kind: "go.mod",
      ok: true,
      note: "has no paths, only the versions",
    });
    lockedBy.set(idOf.get(raw)!, gm.manifest);
  }
  // What an unreadable or broken lockfile covers is not also reported as having no lockfile
  for (const u of unread)
    if (LOCK.test(u.path) && (u.why === "broken" || u.why === "not-in-clone"))
      covered.push({ eco: lockEco(u.path), dir: dirOf(u.path), below: true });
  for (const e of tree) {
    const u = IGNORED.test(e.path) ? undefined : unsupported(e.path);
    if (!u) continue;
    // With the dependencies in pyproject.toml, setup.py is only there for form
    if (
      e.path.endsWith("setup.py") &&
      [...pkgsRaw, ...outRaws].some(
        (r) => r.manifest.endsWith("pyproject.toml") && !r.dynamic && r.dir === dirOf(e.path),
      )
    )
      continue;
    cannotRead(e.path, "unsupported", inDir(dirOf(e.path), u.run));
    if (u.eco) covered.push({ eco: u.eco, dir: dirOf(e.path) });
  }
  // Packages without a list that has the indirect dependencies
  const open = new Map<Pkg, Raw>();
  const lockedNames = new Set(listed.map((x) => `${x.lock}\n${splitAt(bare(x.key))[0]}`));
  const topmost = (ds: string[]) => ds.sort((x, y) => x.length - y.length)[0];
  for (const [r, id] of idOf) {
    const p = pkgs.find((x) => x.id === id);
    if (!p) continue;
    const lock = lockedBy.get(id);
    p.locked = lock !== undefined;
    // The command is the one to run at the root of the workspace
    const sameLock = [...blobs.keys()].filter((l) => LOCK.test(l) && lockEco(l) === EXT_ECO[r.eco]);
    let root = lock === undefined ? r.dir : dirOf(lock);
    let tool: string | undefined = r.tool ?? r.eco;
    if (lock?.endsWith("pnpm-lock.yaml")) tool = "pnpm";
    else if (lock?.endsWith("yarn.lock")) tool = blobs.get(lock)?.includes("__metadata:") ? "yarn" : "yarn@1.";
    else if (lock?.endsWith("package-lock.json")) tool = "npm";
    else if (
      lock === undefined &&
      ![...sameLock.map(dirOf), ...covered.filter((c) => c.eco === EXT_ECO[r.eco]).map((c) => c.dir)].some((d) =>
        above(r.dir, d),
      )
    ) {
      if (r.eco === "npm") {
        root = topmost(raws.filter((x) => x.eco === "npm" && above(r.dir, x.dir)).map((x) => x.dir));
        tool = raws.find((x) => x.eco === "npm" && x.dir === root)?.tool ?? r.tool ?? "npm";
      } else if (r.eco === "maven")
        root = topmost(raws.filter((x) => x.eco === "maven" && above(r.dir, x.dir)).map((x) => x.dir));
      else if (r.eco === "cargo") root = topmost([r.dir, ...[...cargoRenames.keys()].filter((d) => above(r.dir, d))]);
    }
    const oldPoetry = lock?.endsWith("poetry.lock") && /generated by Poetry 1\./.test(blobs.get(lock) ?? "");
    const list = opts.everyFormat ? null : listCommand(tool);
    p.lockCommand = inDir(root, list ?? lockCommand(oldPoetry ? "poetry1" : tool, lock !== undefined));
    if (!p.locked) for (const d of p.declared) unpin(r, d);
    if (p.locked || r.eco === "go") continue;
    // A requirements.txt with everything in it is enough by itself. So is one next to a lockfile of uv or Poetry
    // that has all that is declared: it has the indirect dependencies too
    const beside =
      r.tool === "pip" &&
      sameLock.some((l) => dirOf(l) === r.dir && p.declared.every((d) => lockedNames.has(`${l}\n${d.name}`)));
    if (r.complete || beside) continue;
    open.set(p, r);
    if (isCovered(r)) continue;
    // With Maven and Gradle, a parent or plugin can add dependencies we did not see, so an empty declaration is not proof of having read it all
    if (r.eco === "maven" || r.eco === "gradle" || r.dynamic || p.declared.some((d) => !d.peer))
      cannotRead(p.manifest, "no-lockfile", p.lockCommand);
  }
  // "Development only" can be said only when the ecosystem has no production dependency with unknown contents.
  // Production dependencies of a package without a list, or an unreadable manifest, may bring it in.
  // So may a package with two lockfiles of which only one is read
  const uncertain = new Map([
    ...open,
    ...pkgs.flatMap((p) => {
      const r = [...idOf].find(([, id]) => id === p.id)?.[0];
      return r && isCovered(r) ? [[p, r] as const] : [];
    }),
  ]);
  const carriers = [...uncertain].filter(([p, r]) => r.dynamic || p.direct.some((d) => d.kind !== "dev"));
  const readElsewhere = (u: Unread) => pkgs.some((p) => p.locked && p.eco === "pypi" && p.dir === dirOf(u.path));
  const unreadEcos = new Set(
    unread.filter((u) => !u.outside && !readElsewhere(u)).flatMap((u) => unreadManifestEco(u) ?? []),
  );
  const mayBeProduction = (eco: ExtEco, name: string) =>
    unreadEcos.has(eco) ||
    carriers.some(
      ([p, r]) =>
        EXT_ECO[p.eco] === eco &&
        // Only in Maven does a declaration in the same pom win over an indirect dependency
        !(p.eco === "maven" && r.deps.some((d) => d.main && d.name === name)),
    );
  for (const p of open.keys())
    for (const d of p.declared) if (d.scope === "dev" && mayBeProduction(d.eco, d.name)) d.scope = "unknown";
  for (const of of kinds.values())
    for (const [key, scope] of of)
      if (scope === "dev" && mayBeProduction(extEco[key], splitAt(bare(key))[0])) of.set(key, "unknown");
  const [head, date] = commit
    ? git(repo, ["log", "-1", "--no-show-signature", "--format=%h %cs", commit]).trim().split(" ")
    : ["", ""];
  const tag = opts.ref?.replace(/^(refs\/)?tags\//, "");
  const isDirty = () => {
    try {
      const lines = git(repo, ["status", "--porcelain", "-z", "--no-renames", "-uall"]).split("\0");
      return lines.some((l) => isList(l.slice(3)));
    } catch {
      return true; // a partial clone may lack what Git compares with, so do not claim that nothing changed
    }
  };
  return {
    repo: repoName(repo),
    head,
    date,
    commit,
    ref: opts.ref,
    tag: tag && commitOf(repo, `refs/tags/${tag}`) === commit ? tag : undefined,
    dirty: source === "worktree" && isDirty(),
    files: tree.length,
    pkgs,
    ext: Object.fromEntries([...L.ext].map(([k, v]) => [k, [...v]])),
    resolved: Object.fromEntries([...L.direct].map(([k, v]) => [k, [...v]])),
    entryKinds: Object.fromEntries([...kinds].map(([k, v]) => [k, Object.fromEntries(v)])),
    locks,
    skipped,
    // Nearest to the root first: the screens show only the first few
    unread: unread.sort((x, y) => x.path.split("/").length - y.path.split("/").length),
    ecosystemsSeen: [...ecosystemsSeen].sort(),
    inventory: listed,
    outside,
    extEco,
    facts,
    source,
  };
}

// The key of an external package is "L<number of the lockfile>::name@version". Screens leave out the number
export const bare = (k: string) => k.replace(/^L\d+::/, "");
