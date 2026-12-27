// Reads the parent poms of Maven, the catalogs and locks of Gradle, Go and Python.
// Uses only the text of manifests and lockfiles, and asks nobody.
import { parse as parseToml } from "smol-toml";
import type { Eco, Lock, Scope } from "./generic.mts";

// unknown: the files of the package manager do not say whether it is for production or development
export type Kind = "prod" | "dev" | "build" | "peer" | "unknown";
// main: in Maven, the ordinary jar itself, not a test-jar or one with a classifier
export type RawDep = { name: string; spec: string; kind: Kind; main?: boolean };
export type RawPkg = {
  name: string;
  eco: Eco;
  dir: string;
  manifest: string;
  deps: RawDep[];
  tool?: string;
  dynamic?: boolean;
  complete?: boolean;
};
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

// ---------------------------------------------------------------- Maven
// The version is (1) in the declaration, or else (2) in dependencyManagement of this pom or its parents in the repository.
// ${properties} are replaced from this pom and its parents. What a parent outside (spring-boot-starter-parent) or an imported BOM
// decides cannot be known without asking the network, and is marked as UNMANAGED.
export const UNMANAGED = "(set by a parent or BOM outside this repository)";
export interface Pom {
  path: string;
  dir: string;
  g?: string;
  a: string;
  v?: string;
  parent?: { g: string; a: string; v: string };
  props: Record<string, string>;
  mgmt: Map<string, { v?: string; scope?: string }>; // artifactKey to the version (as declared, may have ${}) and scope
  importsBom: boolean;
  deps: { key: string; g: string; a: string; v?: string; scope?: string; profile: boolean }[];
}
const strip = (xml: string, tag: string) => xml.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g"), "");
const tagOf = (xml: string, tag: string) => xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1]?.trim();
// dependencyManagement applies only to the same type (such as test-jar) and classifier
const artifactKey = (xml: string) =>
  [tagOf(xml, "groupId"), tagOf(xml, "artifactId"), tagOf(xml, "type") || "jar", tagOf(xml, "classifier")].join(":");

export function parsePom(path: string, text: string): Pom | null {
  const xml = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, x: string) => (x.includes("<") ? "" : x));
  const parentXml = xml.match(/<parent>([\s\S]*?)<\/parent>/)?.[1];
  const parent = parentXml
    ? {
        g: tagOf(parentXml, "groupId") ?? "",
        a: tagOf(parentXml, "artifactId") ?? "",
        v: tagOf(parentXml, "version") ?? "",
      }
    : undefined;
  const mgmtXml = strip(xml, "profiles").match(/<dependencyManagement>([\s\S]*?)<\/dependencyManagement>/)?.[1] ?? "";
  const propsXml = xml.match(/<properties>([\s\S]*?)<\/properties>/)?.[1] ?? "";
  const props: Record<string, string> = {};
  for (const m of propsXml.matchAll(/<([\w.\-]+)>([^<]*)<\/\1>/g)) props[m[1]] = m[2].trim();
  const mgmt: Pom["mgmt"] = new Map();
  let importsBom = false;
  for (const m of mgmtXml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const g = tagOf(m[1], "groupId"),
      a = tagOf(m[1], "artifactId"),
      v = tagOf(m[1], "version"),
      scope = tagOf(m[1], "scope");
    if (scope === "import") {
      importsBom = true;
      continue;
    }
    if (g && a) mgmt.set(artifactKey(m[1]), { v, scope });
  }
  const body = ["parent", "build", "dependencyManagement", "profiles", "reporting", "properties"].reduce(strip, xml);
  const head = strip(body, "dependencies");
  const a = tagOf(head, "artifactId");
  if (!a) return null;
  const deps: Pom["deps"] = [];
  const take = (text: string, profile: boolean) => {
    for (const [, d] of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
      const g = tagOf(d, "groupId"),
        ar = tagOf(d, "artifactId");
      if (g && ar)
        deps.push({ key: artifactKey(d), g, a: ar, v: tagOf(d, "version"), scope: tagOf(d, "scope"), profile });
    }
  };
  take(body, false);
  for (const [, p] of xml.matchAll(/<profiles>([\s\S]*?)<\/profiles>/g))
    take(["build", "dependencyManagement", "reporting"].reduce(strip, p), true);
  return {
    path,
    dir: dirOf(path),
    g: tagOf(head, "groupId") ?? parent?.g,
    a,
    v: tagOf(head, "version") ?? parent?.v,
    parent,
    props,
    mgmt,
    importsBom,
    deps,
  };
}

export function mavenManifest(pom: Pom, index: Pom[]): RawPkg {
  // From this pom, up the parents in the repository
  const chain: Pom[] = [pom];
  let external = false;
  for (let cur = pom; cur.parent; ) {
    const up = index.find(
      (p) => p !== cur && p.a === cur.parent!.a && (!cur.parent!.g || p.g === cur.parent!.g) && !chain.includes(p),
    );
    if (!up) {
      external = true;
      break;
    }
    chain.push(up);
    cur = up;
  }
  const expand = (s: string): string | null => {
    let cur = s;
    for (let i = 0; i < 6 && cur.includes("${"); i++) {
      cur = cur.replace(/\$\{([^}]+)\}/g, (m, k: string) => {
        for (const p of chain) if (k in p.props) return p.props[k];
        if (k === "project.version" || k === "version" || k === "revision") return chain.find((p) => p.v)?.v ?? m;
        if (k === "project.groupId") return chain.find((p) => p.g)?.g ?? m;
        if (k === "project.parent.version") return pom.parent?.v ?? m;
        return m;
      });
    }
    return cur.includes("${") ? null : cur;
  };
  const bom = chain.some((p) => p.importsBom);
  const deps: RawDep[] = pom.deps.map((d) => {
    // The declaration of a child replaces that of the parent as a whole: without a scope, test in the parent has no effect
    const managed = chain.flatMap((p) => p.mgmt.get(d.key) ?? []);
    const declared = d.v ?? managed.find((m) => m.v)?.v;
    const scope = d.scope ?? managed[0]?.scope;
    // Without a version, a parent outside or a BOM decides it, and may decide the scope as well
    // Dependencies of a profile are used at some times and not at others
    const elsewhere = d.profile || (!scope && !declared && (external || bom));
    const v = declared ? expand(declared) : null;
    return {
      name: `${d.g}:${d.a}`,
      spec: v ?? (external || bom || declared ? UNMANAGED : "(no version)"),
      kind: scope === "test" ? "dev" : elsewhere ? "unknown" : "prod",
      main: d.key === `${d.g}:${d.a}:jar:`,
    };
  });
  return { name: pom.a, eco: "maven", dir: pom.dir, manifest: pom.path, deps };
}

// ---------------------------------------------------------------- Gradle
// The version catalog (gradle/libs.versions.toml). The accessor libs.a.b.c is the alias a-b-c, a_b_c or a.b.c
type Library = { name: string; version?: string };
export type Catalog = { dir: string; libs: Map<string, Library>; bundles: Map<string, string[]> };
const accessorKey = (alias: string) => alias.toLowerCase().replace(/[._]/g, "-");
export function parseCatalog(path: string, text: string): Catalog {
  const t = parseToml(text) as {
    versions?: Record<string, string | { require?: string; strictly?: string; prefer?: string }>;
    libraries?: Record<string, any>;
  };
  const ver = (v: any): string | undefined => {
    if (typeof v === "string") return v;
    if (v && typeof v === "object") {
      if (v.ref) {
        const r = t.versions?.[v.ref];
        return typeof r === "string" ? r : (r?.strictly ?? r?.require ?? r?.prefer);
      }
      return v.strictly ?? v.require ?? v.prefer;
    }
    return undefined;
  };
  const libs: Catalog["libs"] = new Map();
  for (const [alias, def] of Object.entries(t.libraries ?? {})) {
    let name: string, version: string | undefined;
    if (typeof def === "string") {
      const [g, a, v] = def.split(":");
      name = `${g}:${a}`;
      version = v;
    } else if (def.module) {
      name = def.module;
      version = ver(def.version);
    } else {
      name = `${def.group}:${def.name}`;
      version = ver(def.version);
    }
    libs.set(accessorKey(alias), { name, version });
  }
  const bundles: Catalog["bundles"] = new Map();
  for (const [alias, members] of Object.entries(t.bundles ?? {}))
    if (Array.isArray(members)) bundles.set(accessorKey(alias), members.map(String));
  const d = dirOf(path);
  return { dir: d.endsWith("/gradle") ? d.slice(0, -7) : d === "gradle" ? "" : d, libs, bundles };
}
/** The libraries that libs.a.b or libs.bundles.x stands for. Empty when the catalog does not have it */
export function catalogRefs(c: Catalog | undefined, accessor: string): Library[] {
  const bundle = accessor.match(/^bundles\.(.+)$/)?.[1];
  const aliases = bundle ? (c?.bundles.get(accessorKey(bundle)) ?? []) : [accessor];
  return aliases.flatMap((a) => c?.libs.get(accessorKey(a)) ?? []);
}

/** From the name of a configuration in build.gradle. Only the standard ones decide: others can be named freely */
export function gradleKind(configuration: string): Kind {
  if (/^test(Implementation|CompileOnly|RuntimeOnly|AnnotationProcessor)$/.test(configuration)) return "dev";
  if (/^(release)?(implementation|api|compileOnly(Api)?|runtimeOnly|kapt|annotationProcessor)$/i.test(configuration))
    return "prod";
  return "unknown";
}
const PRODUCTION = /^(release)?runtimeClasspath$/i;
/** From the standard classpaths in gradle.lockfile only. production: whether the file also locks a production classpath */
export function gradleScope(confs: string[], production: boolean): Scope {
  if (confs.some((c) => PRODUCTION.test(c) || /^(release)?compileClasspath$/i.test(c))) return "prod";
  const tests = confs.every((c) => /^test((Compile|Runtime)Classpath|AnnotationProcessor)$/.test(c));
  return tests && production ? "dev" : "unknown";
}
/** Each configuration can be locked by itself. Those without contents are under "empty=" */
export const locksProduction = (text: string) =>
  text.split("\n").some(
    (l) =>
      !l.startsWith("#") &&
      l
        .slice(l.indexOf("=") + 1)
        .split(",")
        .some((c) => PRODUCTION.test(c)),
  );
export function gradleLockfile(text: string): { name: string; version: string; confs: string[] }[] {
  const out: { name: string; version: string; confs: string[] }[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^([^#=:\s]+):([^#=:\s]+):([^=\s]+)=(.*)$/);
    if (m) out.push({ name: `${m[1]}:${m[2]}`, version: m[3], confs: m[4].split(",") });
    else if (line.trim() && !/^\s*#|^empty=/.test(line)) throw new Error("a line was cut off");
  }
  return out;
}

// ---------------------------------------------------------------- Go
// Since go 1.17, go.mod lists all indirect dependencies (the pruned module graph), but not who brought them in,
// and not what is only for tests.
export interface GoMod {
  module: string;
  dir: string;
  manifest: string;
  goMinor: number;
  requires: { path: string; version: string; indirect: boolean }[];
  replaces: { from: string; fromVersion?: string; to: string; version?: string; local: boolean }[];
}
export function parseGoMod(path: string, text: string): GoMod | null {
  const mod: GoMod = { module: "", dir: dirOf(path), manifest: path, goMinor: 0, requires: [], replaces: [] };
  let block: "" | "require" | "replace" | "other" = "";
  const require = (line: string, indirect: boolean) => {
    const [p, v] = line.split(/\s+/);
    if (!v) throw new Error("a require has no version");
    mod.requires.push({ path: p, version: v, indirect });
  };
  for (const raw of text.split("\n")) {
    const indirect = /\/\/\s*indirect/.test(raw);
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (block) {
      if (line === ")") {
        block = "";
        continue;
      }
      if (block === "require") require(line, indirect);
      else if (block === "replace") addReplace(mod, line);
      continue;
    }
    const m = line.match(/^(module|go|require|replace|exclude|retract|tool|godebug|toolchain)\b\s*(.*)$/);
    if (!m) continue;
    const [, kw, rest] = m;
    if (kw === "module") mod.module = rest.replace(/^"|"$/g, "");
    else if (kw === "go") mod.goMinor = Number(rest.match(/^1\.(\d+)/)?.[1] ?? 0);
    else if (rest === "(") block = kw === "require" ? "require" : kw === "replace" ? "replace" : "other";
    else if (kw === "require") require(rest, indirect);
    else if (kw === "replace") addReplace(mod, rest);
  }
  if (!mod.module && text.trim()) throw new Error("no module line");
  return mod.module ? mod : null;
}
function addReplace(mod: GoMod, line: string) {
  const [l, r] = line.split("=>").map((s) => s.trim());
  if (!l || !r) return;
  const [from, fromVersion] = l.split(/\s+/),
    [to, version] = r.split(/\s+/);
  mod.replaces.push({ from, fromVersion, to, version, local: /^(\.|\/)/.test(to) });
}
// The modules in go.mod. One that is replaced by another is found by its original name and by the new one
export function goListed(mod: GoMod, q: GoMod["requires"][number]): { name: string; version: string }[] {
  const reps = mod.replaces.filter((r) => r.from === q.path);
  const rep = reps.find((r) => r.fromVersion === q.version) ?? reps.find((r) => !r.fromVersion);
  const asked = { name: q.path, version: q.version };
  if (!rep || rep.local || !rep.version) return [asked];
  const real = { name: rep.to, version: rep.version };
  return rep.to === q.path ? [real] : [asked, real];
}

// ---------------------------------------------------------------- Python
export const pyName = (s: string) => s.toLowerCase().replace(/[-_.]+/g, "-");
function req(line: string): { name: string; spec: string } | null {
  const s = line.split(";")[0].trim();
  const m = s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/);
  if (!m) return null;
  const spec = m[2].replace(/^\(|\)$/g, "").trim();
  return { name: pyName(m[1]), spec: /^==\s*[\w.+!*-]+$/.test(spec) ? spec.replace(/^==\s*/, "") : spec };
}
const groupKind = (group: string): "dev" | "unknown" => (group.toLowerCase() === "dev" ? "dev" : "unknown");
export function pyprojectManifest(path: string, text: string): RawPkg | null {
  const t = parseToml(text) as Record<string, any>;
  const deps: RawDep[] = [];
  const add = (lines: unknown, kind: Kind) => {
    for (const l of Array.isArray(lines) ? lines : [])
      if (typeof l === "string") {
        const r = req(l);
        if (r) deps.push({ ...r, kind });
      }
  };
  const name: string | undefined = t.project?.name ?? t.tool?.poetry?.name;
  add(t.project?.dependencies, "prod");
  // Extras and groups can be named freely. Only dev means development to uv and Poetry
  for (const lines of Object.values(t.project?.["optional-dependencies"] ?? {})) add(lines, "unknown");
  for (const [g, lines] of Object.entries(t["dependency-groups"] ?? {})) add(lines, groupKind(g));
  add(t.tool?.uv?.["dev-dependencies"], "dev");
  const poetry = (tbl: Record<string, any> | undefined, kind: Kind) => {
    for (const [k, v] of Object.entries(tbl ?? {}))
      if (k.toLowerCase() !== "python")
        deps.push({ name: pyName(k), spec: typeof v === "string" ? v : (v?.version ?? ""), kind });
  };
  poetry(t.tool?.poetry?.dependencies, "prod");
  poetry(t.tool?.poetry?.["dev-dependencies"], "dev");
  for (const [g, grp] of Object.entries(t.tool?.poetry?.group ?? {}) as [string, any][])
    poetry(grp?.dependencies, g === "main" ? "prod" : groupKind(g));
  // A pyproject.toml that only configures tools does not count. One without a name does when it declares dependencies
  if (!name && !deps.length) return null;
  const dir = dirOf(path);
  const id = name ? pyName(name) : dir ? path : "(root)"; // not the name of the directory, which may be the name of a library
  return {
    name: id,
    eco: "pypi",
    dir,
    manifest: path,
    deps,
    tool: t.tool?.poetry ? "poetry" : "uv",
    // leaves the dependencies to setup.py or the like
    dynamic: (t.project?.dynamic ?? []).includes("dependencies"),
  };
}
// requirements*.txt: every file is one package, named by its path so that it cannot be taken for a library
// partly: has lines we cannot tell the package of. includes: other files read with -r
export function requirementsManifest(
  path: string,
  text: string,
): { pkg: RawPkg | null; partly: boolean; includes: string[] } {
  const kind: Kind = "unknown"; // pip does not know production and development. The name of the file is only a hint
  const deps: RawDep[] = [];
  const includes: string[] = [];
  let partly = false;
  for (const raw of text.replace(/\\\n/g, " ").split("\n")) {
    const l = raw
      .replace(/(^|\s)#.*$/, "")
      .replace(/\s--hash[= ]\S+/g, "")
      .replace(/^\s*(-e|--editable)[= ]\s*/, "")
      .trim();
    if (!l) continue;
    const include = l.match(/^(?:-r|--requirement)[= ]?\s*(.+)$/)?.[1];
    if (include) {
      if (/^\w+:\/\//.test(include)) partly = true;
      else includes.push(include);
    } else if (l.startsWith("-")) {
      // Other options (where to download, constraints) add no packages
    } else if (/^(\w+\+)?\w+:\/\//.test(l)) {
      const egg = l.match(/#(?:.*&)?egg=([\w.-]+)/)?.[1];
      if (egg) deps.push({ name: pyName(egg), spec: l, kind });
      else partly = true;
    } else if (/^[./]/.test(l)) {
      // The manifest inside a directory is read by itself
      if (/\.(whl|zip|tar\.\w+|tgz)$/.test(l)) partly = true;
    } else {
      const r = req(l);
      if (r) deps.push({ ...r, kind });
      else partly = true;
    }
  }
  // The output of pip-compile and the like locks everything, indirect dependencies too. Its header tells it from one written by hand
  const generated = /autogenerated by|^\s*# via|\s--hash[= ]/m.test(text);
  const complete = generated && deps.every((d) => /^\d[\w.!+-]*$/.test(d.spec));
  const pkg: RawPkg = { name: path, eco: "pypi", dir: dirOf(path), manifest: path, deps, tool: "pip", complete };
  return { pkg: deps.length ? pkg : null, partly, includes };
}

export const addE = (m: Map<string, Set<string>>, a: string, b: string) => {
  if (!m.has(a)) m.set(a, new Set());
  m.get(a)!.add(b);
};
// One entry in several sections: the strongest counts, prod > unknown > dev
export const setKind = (m: Map<string, Map<string, Scope>>, fp: string, key: string, scope: Scope) => {
  const of = m.get(fp) ?? new Map<string, Scope>();
  const cur = of.get(key);
  if (!cur || cur === "dev" || scope === "prod") of.set(key, scope);
  m.set(fp, of);
};
export const addEntry = (L: Lock, fp: string, key: string, scope: Scope) => {
  addE(L.direct, fp, key);
  L.kinds ??= new Map();
  setKind(L.kinds, fp, key, scope);
};

// uv.lock: members of the workspace (source is virtual, editable or directory) are packages of this repository.
// memberOf: name to the id of a package of this repository (out: when outside the product). root: the pyproject.toml next to the lockfile
export function uvLock(text: string, memberOf: Map<string, string>, L: Lock, root?: string) {
  type Dep = { name: string; version?: string };
  const t = parseToml(text) as {
    manifest?: { "dependency-groups"?: Record<string, Dep[]> };
    package?: {
      name: string;
      version?: string;
      source?: Record<string, unknown>;
      dependencies?: Dep[];
      "optional-dependencies"?: Record<string, Dep[]>;
      "dev-dependencies"?: Record<string, Dep[]>;
    }[];
  };
  const pk = t.package ?? [];
  const versions = new Map<string, string[]>();
  for (const p of pk) versions.set(pyName(p.name), [...(versions.get(pyName(p.name)) ?? []), p.version ?? ""]);
  const key = (n: string, v?: string) => `${pyName(n)}@${v ?? versions.get(pyName(n))?.[0] ?? ""}`;
  const isLocal = (p: (typeof pk)[number]) =>
    ["virtual", "editable", "directory"].some((k) => p.source?.[k] !== undefined);
  // Only local ones: a package from elsewhere can have the same name
  const own = new Map(pk.filter(isLocal).map((p) => [pyName(p.name), memberOf.get(pyName(p.name))]));
  const isProduct = (n: string) => own.get(pyName(n))?.startsWith("out:") === false;
  const targets = (list?: Dep[]) => (list ?? []).filter((d) => !isProduct(d.name)).map((d) => key(d.name, d.version));
  const flat = (groups?: Record<string, Dep[]>) => Object.values(groups ?? {}).flat();
  const member = (id: string, p: Omit<(typeof pk)[number], "name">) => {
    L.members ??= new Set();
    L.members.add(id);
    const enter = (deps: Dep[] | undefined, scope: Scope) => {
      for (const k of targets(deps)) addEntry(L, id, k, scope);
    };
    enter(p.dependencies, "prod");
    enter(flat(p["optional-dependencies"]), "unknown");
    for (const [g, deps] of Object.entries(p["dev-dependencies"] ?? {})) enter(deps, groupKind(g));
  };
  for (const p of pk) {
    const deps = [...(p.dependencies ?? []), ...flat(p["optional-dependencies"])];
    const id = isLocal(p) ? own.get(pyName(p.name)) : undefined;
    if (id) member(id, p);
    if (isProduct(p.name) && isLocal(p)) continue;
    const from = key(p.name, p.version);
    for (const k of targets(deps)) addE(L.ext, from, k);
    if (isLocal(p)) {
      L.locals ??= new Map();
      L.locals.set(from, { name: pyName(p.name), version: p.version ?? "" });
    }
  }
  if (root) member(root, { "dev-dependencies": t.manifest?.["dependency-groups"] });
}

// poetry.lock does not have the project itself, so the versions are looked up by the names in the manifest
export function poetryLock(text: string, fp: string | undefined, declared: string[], L: Lock) {
  const t = parseToml(text) as {
    package?: { name: string; version: string; dependencies?: Record<string, unknown> }[];
  };
  const pk = t.package ?? [];
  const byName = new Map<string, string[]>();
  for (const p of pk) byName.set(pyName(p.name), [...(byName.get(pyName(p.name)) ?? []), p.version]);
  // With more than one version, conditions decide which is used. Any of them may be
  for (const p of pk)
    for (const dn of Object.keys(p.dependencies ?? {}))
      for (const v of byName.get(pyName(dn)) ?? []) addE(L.ext, `${pyName(p.name)}@${p.version}`, `${pyName(dn)}@${v}`);
  if (fp) for (const n of declared) for (const v of byName.get(n) ?? []) addE(L.direct, fp, `${n}@${v}`);
}
