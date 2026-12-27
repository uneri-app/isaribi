// What isaribi has no readable list for, and the package manager's command that would show or write one.
// Making the list is the package manager's job and running it is the user's: isaribi only prints the command.

export type Why =
  | "unsupported"
  | "broken"
  | "not-in-clone"
  | "no-lockfile"
  | "partial-lockfile"
  | "submodule"
  | "declared-not-locked"
  | "partly-read";
export interface Unread {
  path: string;
  why: Why;
  run: string | null; // never executed by isaribi
}

// Files that say what is installed, in a format isaribi does not read. eco: the ecosystem whose lockfile it replaces.
const UNSUPPORTED: { file: RegExp; run: string | null; eco?: "npm" | "pypi" }[] = [
  { file: /^Gemfile(\.lock)?$/, run: "bundle list" },
  { file: /^composer\.(json|lock)$/, run: "composer show" },
  { file: /\.(cs|fs|vb)proj$|^packages\.lock\.json$/, run: "dotnet list package --include-transitive" },
  { file: /^npm-shrinkwrap\.json$/, run: "npm ls --all", eco: "npm" },
  { file: /^bun\.lockb?$/, run: "bun pm ls --all", eco: "npm" },
  { file: /^deno\.lock$/, run: null, eco: "npm" },
  { file: /^Pipfile(\.lock)?$/, run: "pipenv graph", eco: "pypi" },
  { file: /^pdm\.lock$/, run: "pdm list --tree", eco: "pypi" },
  { file: /^setup\.py$/, run: null },
  { file: /^Package\.(swift|resolved)$/, run: "swift package show-dependencies" },
  { file: /^mix\.(exs|lock)$/, run: "mix deps.tree" },
  { file: /^environment\.ya?ml$|^conda-lock\.ya?ml$/, run: "conda list" },
  { file: /^pixi\.lock$/, run: "pixi list" },
  { file: /^pylock(\..+)?\.toml$/, run: null },
  { file: /^(Podfile|Cartfile)(\.lock|\.resolved)?$/, run: null },
  { file: /^packages\.config$|^Directory\.Packages\.props$/, run: "dotnet list package --include-transitive" },
  { file: /^build\.sbt$/, run: "sbt dependencyTree" },
  { file: /^conanfile\.(txt|py)$|^vcpkg\.json$/, run: null },
  { file: /^project\.clj$/, run: "lein deps :tree" },
  { file: /^deps\.edn$/, run: "clojure -Stree" },
  { file: /^stack\.yaml\.lock$|^cabal\.project\.freeze$|\.cabal$/, run: null },
  { file: /^(rebar|renv)\.lock$|^(Gopkg|glide)\.lock$|^bower\.json$|^ivy\.xml$/, run: null },
  { file: /^pubspec\.(yaml|lock)$/, run: "dart pub deps" },
];
export const unsupported = (path: string) => {
  const file = path.slice(path.lastIndexOf("/") + 1);
  return UNSUPPORTED.find((u) => u.file.test(file));
};

// The paths come from the repository, so the shell must not interpret them when the command is pasted
const quote = (path: string) => (/^[\w@][\w./@-]*$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);
/** The command, run from the root of the repository. null when the directory cannot be written on one line. */
export function inDir(dir: string, command: string | null): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is being refused
  if (command === null || /[\u0000-\u001f\u007f-\u009f]/.test(dir)) return null;
  if (!dir) return command;
  return `cd ${quote(dir.startsWith("-") ? `./${dir}` : dir)} && ${command}`;
}
const PNPM_LIST = "pnpm list -r --depth Infinity";
const YARN1_LIST = "yarn list";
const YARN_LIST = "yarn info --all --recursive --name-only";
// Formats isaribi can read, but not checked against the package manager's own output yet. Until then they count as not
// read. To support one: check it, then remove it here and move it in the README.
const NOT_YET: { file: RegExp; run: (text: string) => string; eco?: "npm" }[] = [
  { file: /^pnpm-lock\.yaml$/, run: () => PNPM_LIST, eco: "npm" },
  {
    file: /^yarn\.lock$/,
    run: (text) => (text.includes("__metadata:") ? YARN_LIST : YARN1_LIST),
    eco: "npm",
  },
  { file: /^uv\.lock$/, run: () => "uv tree" },
  { file: /^poetry\.lock$/, run: () => "poetry show" },
  { file: /^pyproject\.toml$|\.txt$/, run: () => "pip list" },
  { file: /^go\.mod$/, run: () => "go list -m all" },
  { file: /^(build\.gradle(\.kts)?|gradle\.lockfile)$/, run: () => "gradle dependencies" },
];
export const notYet = (path: string) => {
  const file = path.slice(path.lastIndexOf("/") + 1);
  return NOT_YET.find((u) => u.file.test(file));
};
/** In a partial clone, Git gets a file when it is asked to show it. */
export const showCommand = (commit: string, path: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is being refused
  /[\u0000-\u001f\u007f-\u009f]/.test(path) ? null : `git show ${quote(`${commit.slice(0, 12)}:${path}`)}`;
// Only what the user has to initialize; the submodule is a repository of its own
export const submoduleCommand = (path: string) => {
  const cd = inDir(path, "");
  return cd === null ? null : `git submodule update --init ${quote(path.startsWith("-") ? `./${path}` : path)}`;
};

// Writes only the lockfile where the tool can do so, and never runs the scripts of the packages
const LOCK: Record<string, string> = {
  npm: "npm install --package-lock-only",
  pnpm: "pnpm install --lockfile-only",
  yarn1: "yarn install --ignore-scripts",
  yarn: "yarn install --mode=update-lockfile",
  cargo: "cargo generate-lockfile",
  uv: "uv lock",
  poetry: "poetry lock",
  maven: "mvn dependency:tree",
  gradle: "gradle dependencies",
  go: "go list -m all",
  pip: "pip list",
};
// For a lockfile that exists but is out of date: add what is missing and keep the other versions as they are
const RELOCK: Record<string, string> = {
  ...LOCK,
  cargo: "cargo update --workspace",
  poetry1: "poetry lock --no-update",
};
/** The command to show instead of lockCommand when isaribi would not read the lockfile it writes. */
export function listCommand(tool: string | undefined): string | null {
  const [name, version] = (tool ?? "").split("@");
  if (name === "pnpm") return PNPM_LIST;
  if (name === "yarn") return version?.startsWith("1.") ? YARN1_LIST : YARN_LIST;
  return null;
}
/** tool: a key of LOCK, or the "packageManager" field of a package.json such as "yarn@4.1.0". */
export function lockCommand(tool: string | undefined, exists = false): string | null {
  const [name, version] = (tool ?? "").split("@");
  return (exists ? RELOCK : LOCK)[name === "yarn" && version?.startsWith("1.") ? "yarn1" : name] ?? null;
}
