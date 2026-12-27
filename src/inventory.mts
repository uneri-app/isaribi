// Every external package a lockfile lists, whether or not a dependency path reaches it.
// Written apart from the graph readers in generic.mts on purpose: what one of them misses, the other still finds.
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { gradleLockfile, pyName } from "./more.mts";

export interface Listed {
  name: string;
  version: string; // "" when the lockfile does not say
  dir?: string; // a local directory (relative to the lockfile), which may hold a package of the repository. "": not said which
  facts?: Facts;
}
/** What the lockfile says about the package besides its version. */
export interface Facts {
  license?: string; // as written, not always an SPDX expression
  hash?: { alg: "SHA-512" | "SHA-384" | "SHA-256" | "SHA-1"; hex: string };
  url?: string;
  mixed?: true; // the lockfile has this version from more than one source, so neither hash nor url is for all of them
}
type Dict<T = unknown> = Record<string, T>;

// "name@rest", where the name may be scoped
export const splitAt = (s: string): [string, string] => {
  const i = s.indexOf("@", 1);
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
};

/** The directory of a "file:../dir" reference. undefined for a tarball and for anything that is not a file: reference. */
const localDir = (range: string) =>
  range.startsWith("file:") && !/\.(tgz|tar\.gz|tar)([#:]|$)/.test(range)
    ? range.slice(5).replace(/(#|::).*$/, "")
    : undefined;
// An entry without a name is the end of a file that was cut off
const named = (name: string | undefined) => {
  if (!name) throw new Error("an entry has no name");
  return name;
};

const some = (f: Facts): Facts | undefined => {
  const known = Object.entries(f).filter(([, v]) => v !== undefined);
  return known.length ? Object.fromEntries(known) : undefined;
};
const HASHES = [
  ["sha512", "SHA-512", 64],
  ["sha384", "SHA-384", 48],
  ["sha256", "SHA-256", 32],
  ["sha1", "SHA-1", 20],
] as const;
/** The strongest hash of a Subresource Integrity string, such as "sha1-... sha512-...". */
function hashOf(integrity: unknown): Facts["hash"] {
  if (typeof integrity !== "string") return undefined;
  const parts = integrity.split(/\s+/);
  for (const [prefix, alg, size] of HASHES) {
    const found = parts.find((p) => p.startsWith(`${prefix}-`));
    const bytes = Buffer.from(found?.slice(prefix.length + 1).split("?")[0] ?? "", "base64");
    if (bytes.length === size) return { alg, hex: bytes.toString("hex") };
  }
  return undefined;
}
/** Where a package is downloaded from, without the user, the password and the query, which can hold a token. */
function addressOf(resolved: unknown): string | undefined {
  if (typeof resolved !== "string" || !/^(https?|ssh|git(\+\w+)?):\/\//i.test(resolved)) return undefined;
  try {
    const u = new URL(resolved);
    u.username = u.password = u.search = "";
    return u.href;
  } catch {
    return undefined;
  }
}
/** npm 6 and older write the address as the version of what does not come from a registry. */
export const withoutSecrets = (version: string) =>
  /^[a-z][\w+.-]*:\/\//i.test(version) ? (addressOf(version) ?? "") : version;

/** What holds for both of two entries with the same name and version. A fork from Git often keeps the version. */
export function mergeFacts(x: Facts, y: Facts): Facts {
  const both = { ...y, ...x };
  if (x.mixed || y.mixed) return { ...some({ license: both.license }), mixed: true };
  const silent = (f: Facts) => !f.url && !f.hash;
  const sameHash = x.hash && y.hash && x.hash.alg === y.hash.alg ? x.hash.hex === y.hash.hex : undefined;
  if (silent(x) || silent(y) || (sameHash ?? (x.url && x.url === y.url))) return both;
  return { ...some({ license: x.license === y.license ? x.license : undefined }), mixed: true };
}
/** Old packages have an object, or a list of them. */
function licenseText(license: unknown): string | undefined {
  if (Array.isArray(license)) return license.flatMap((l) => licenseText(l) ?? []).join(", ") || undefined;
  if (license && typeof license === "object") return licenseText((license as { type?: unknown }).type);
  return typeof license === "string" && license.trim() ? license.trim() : undefined;
}

function cargo(text: string): Listed[] {
  const t = parseToml(text) as { package?: (Partial<Listed> & { source?: string; checksum?: string })[] };
  // A crate without a source is in some directory of the repository; Cargo.lock does not say which
  return (t.package ?? []).map(({ name, version = "", source, checksum }) => ({
    name: named(name),
    version,
    dir: source ? undefined : "",
    facts: some({
      hash: /^[0-9a-f]{64}$/.test(checksum ?? "") ? { alg: "SHA-256", hex: checksum as string } : undefined,
      url: addressOf(source), // from Git; "registry+https://..." is not where the crate is
    }),
  }));
}

function npm(text: string): Listed[] {
  type Entry = {
    name?: string;
    version?: string;
    link?: boolean;
    dependencies?: Dict<Entry>;
    license?: unknown;
    integrity?: unknown;
    resolved?: unknown;
  };
  const factsOf = (e: Entry) =>
    some({ license: licenseText(e.license), hash: hashOf(e.integrity), url: addressOf(e.resolved) });
  const lock = JSON.parse(text) as { packages?: Dict<Entry>; dependencies?: Dict<Entry> };
  if (lock.packages)
    return Object.entries(lock.packages).flatMap(([path, e]) => {
      const name = e.name ?? path.slice(path.lastIndexOf("node_modules/") + 13);
      return path.includes("node_modules/") && !e.link ? [{ name, version: e.version ?? "", facts: factsOf(e) }] : [];
    });
  // npm 6 and older: nested "dependencies"; an alias is written in the version as npm:name@1.0.0
  const out: Listed[] = [];
  const visit = (deps: Dict<Entry> = {}) => {
    for (const [name, e] of Object.entries(deps)) {
      const v = withoutSecrets(String(e.version ?? ""));
      if (v.startsWith("npm:")) {
        const [real, version] = splitAt(v.slice(4));
        out.push({ name: real, version, facts: factsOf(e) });
      } else out.push({ name, version: v, dir: localDir(v), facts: factsOf(e) });
      visit(e.dependencies);
    }
  };
  visit(lock.dependencies);
  return out;
}

// The YAML lockfiles are read line by line: a repository can hold dozens of them, and only the keys are needed
const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, "$2");

/** The name and version of a "packages" key of pnpm. The body has them when the key does not (git, tarballs). */
export function pnpmPackage(raw: string, body: { name?: unknown; version?: unknown } = {}): Listed {
  const key = raw.replace(/\(.*$/, "").replace(/^\//, "");
  // [registry.host/]name/1.0.0_peer@2 (up to v5), otherwise name@1.0.0
  const old = key.match(/^(?:[^/@]+\.[^/@]+\/)?(@[^/]+\/[^/@]+|[^/@]+)\/(\d[^_/]*)/);
  const [full, version] = old ? [old[1], old[2]] : splitAt(key);
  const name = full.match(/(@[^/]+\/[^/]+|[^/]+)$/)?.[1] ?? full;
  const dir = localDir(key.slice(Math.max(0, key.search(/(^|@)file:/))).replace(/^@/, ""));
  return { name: String(body.name ?? name), version: String(body.version ?? version), dir };
}

// pnpm can put a document for its own tools before the one for the project
const pnpm = (text: string) => text.split(/^---\s*$/m).flatMap(pnpmDocument);

function pnpmDocument(text: string): Listed[] {
  type Body = { name?: string; version?: string };
  const sections: Dict<Dict<Body>> = { packages: {}, snapshots: {} };
  // Newer versions of pnpm write the document as JSON
  if (/^\s*\{/.test(text)) {
    const doc = parseYaml(text) as Dict<Dict<Body>>;
    for (const s of Object.keys(sections)) sections[s] = doc[s] ?? {};
    text = "";
  }
  let section = "";
  let body: Body = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) section = line.replace(/:.*$/, "");
    // "  name@1.0.0:", or "  ? name@1.0.0(...)" when the key is very long
    const key = line.match(/^ {2}(?:(\S.*):(?: \{.*\})?|\? (\S.*))$/);
    if (key && !line.startsWith("  : ") && sections[section]) {
      body = {};
      sections[section][unquote(key[1] ?? key[2])] = body;
    }
    const field = line.match(/^ {4}(name|version): (\S+)$/);
    if (field) body[field[1] as keyof Body] = unquote(field[2]);
  }
  const entries = Object.entries(Object.keys(sections.packages).length ? sections.packages : sections.snapshots);
  return entries.map(([key, b]) => pnpmPackage(key, b));
}

function yarn(text: string): Listed[] {
  const out: Listed[] = [];
  let name = "";
  let version = "";
  let dir: string | undefined;
  const flush = () => {
    if (name) out.push({ name, version, dir });
    name = version = "";
    dir = undefined;
  };
  for (const line of text.split(/\r?\n/)) {
    // A very long key is written as "? key", with its ":" on the next line
    if (/^[^\s#:]/.test(line)) {
      flush();
      if (!/^\? |:$/.test(line)) throw new Error("an entry was cut off");
      const [alias, range] = splitAt(
        line
          .replace(/^\? /, "")
          .split(",")[0]
          .replace(/^"|"?:?$/g, ""),
      );
      if (alias.startsWith("__metadata")) continue;
      name = range.startsWith("npm:") && range.indexOf("@", 5) > 0 ? splitAt(range.slice(4))[0] : alias;
      if (/^(workspace|link|portal):/.test(range)) name = "";
      dir = localDir(range);
    }
    version ||= line.match(/^ {2}version:? "?([^"]+)"?$/)?.[1] ?? "";
    // berry: the real name of an alias is here
    const real = line.match(/^ {2}resolution: "?([^"]+)"?$/);
    if (real && name) {
      const [actual, from] = splitAt(real[1]);
      name = /^(workspace|link|portal):/.test(from) ? "" : actual;
    }
  }
  flush();
  return out;
}

function python(text: string): Listed[] {
  const t = parseToml(text) as { package?: (Partial<Listed> & { source?: Dict })[] };
  return (t.package ?? [])
    .map((p) => ({ ...p, name: pyName(named(p.name)) }))
    .filter((p) => !["virtual", "editable", "directory"].some((k) => p.source?.[k] !== undefined))
    .map(({ name, version = "", source }) => ({
      name,
      version,
      dir: source?.type === "directory" ? String(source.url) : undefined, // Poetry
    }));
}

// Something every lockfile of the kind has. Without it the file is not a list, however empty it looks
const MARKER: Dict<RegExp> = {
  "Cargo.lock": /^\[\[package\]\]/m,
  "package-lock.json": /"(lockfileVersion|packages|dependencies)"\s*:/,
  "pnpm-lock.yaml": /^\s*"?(lockfileVersion|shrinkwrapVersion)"?:/m,
  "yarn.lock": /^(# yarn lockfile v1|__metadata:)/m,
  "uv.lock": /^version\s*=/m,
  "poetry.lock": /^(\[metadata\]|\[\[package\]\]|package\s*=)/m,
};
/** Throws when the text is not a readable lockfile of the kind. */
export function assertLockfile(kind: string, text: string) {
  // The line-based formats can be read, wrongly, in the middle of a merge conflict
  if (/^(<{7}|>{7}) /m.test(text)) throw new Error("merge conflict markers");
  if (MARKER[kind] && !MARKER[kind].test(text)) throw new Error("not a lockfile of this kind");
}

export function inventory(kind: string, text: string): Listed[] {
  if (kind === "Cargo.lock") return cargo(text);
  if (kind === "package-lock.json") return npm(text);
  if (kind === "pnpm-lock.yaml") return pnpm(text);
  if (kind === "yarn.lock") return yarn(text);
  if (kind === "uv.lock" || kind === "poetry.lock") return python(text);
  if (kind === "gradle.lockfile") return gradleLockfile(text).map(({ name, version }) => ({ name, version }));
  throw new Error(`unknown lockfile: ${kind}`);
}
