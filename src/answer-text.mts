// An answer as text for the terminal. The browser has its own wording (web/src/locales/).
import type { Answer, VersionHit } from "../web/src/answer.js";
import { text } from "../web/src/locales/en.js";
import { summarize } from "../web/src/summary.js";
import type { Analysis, Scope } from "./generic.mts";
import { gaps } from "./sbom-model.mts";

const LIMIT = 10;
const SCOPE: Record<Scope, string> = {
  prod: "production",
  dev: "development and tests only",
  unknown: "production or development: unknown",
};
const PRESENT: Record<Scope, string> = {
  prod: "in this repository, used in production",
  dev: "in this repository, used only for development and tests",
  unknown: "in this repository; could not tell production from development",
};

// Names and paths come from the repository: keep them from moving the cursor or adding lines
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is being removed
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
const capped = <T,>(items: T[], line: (x: T) => string, indent: string) => [
  ...items.slice(0, LIMIT).map((x) => `${indent}${clean(line(x))}`),
  ...(items.length > LIMIT ? [`${indent}... and ${items.length - LIMIT} more (--json lists them all)`] : []),
];
const versionOf = (v: { version: string | null; spec: string | null }) =>
  v.version ?? (v.spec ? `${v.spec} (declared; exact version unknown)` : "version unknown");

function headline(x: Answer): string {
  if (summarize(x).state === "yesDevUnsure")
    return "in this repository, used for development and tests; could not confirm for production";
  if (x.presence === "present") return PRESENT[x.ecosystems.some((e) => e.scope === "prod") ? "prod" : weakest(x)];
  if (summarize(x).state === "outsideUnsure")
    return "in this repository, in examples, tests and the like; could not confirm for the product";
  if (x.presence === "outside") return "in this repository, outside the product (examples, tests and the like)";
  if (x.presence === "own") return "a package of this repository itself, not one it installs";
  if (summarize(x).state === "noOutsideUnsure")
    return "not in the product; could not confirm for examples, tests and the like";
  if (x.presence === "absent") return "not in this repository";
  if (x.ecosystems.length) return "declared, but the exact version could not be confirmed";
  return "could not confirm";
}
const weakest = (x: Answer): Scope => (x.ecosystems.some((e) => e.scope === "unknown") ? "unknown" : "dev");

const versionLines = (v: VersionHit, unsure: boolean) => [
  `  ${clean(versionOf(v))}  ${unsure ? "development and tests" : SCOPE[v.scope]}`,
  ...(v.paths.length
    ? capped(v.paths, (p) => `${p.pkg} (${p.dir || "."})${p.via ? ` via ${p.via}` : ""}: ${p.path.join(" → ")}`, "    ")
    : ["    listed in the lockfile; no dependency path found"]),
];

function unreadLines(x: Answer): string[] {
  if (!x.unread.length) return [];
  const missing = capped(x.unread, (u) => `${u.path}: ${text.why[u.why]}`, "  ");
  const runs = [...new Set(x.unread.slice(0, LIMIT).flatMap((u) => u.run ?? []))];
  const title = summarize(x).openNotes ? "Why:" : "Not covered by this answer:";
  if (!runs.length) return ["", title, ...missing];
  const commands = runs.map((c) => `  ${clean(c)}`);
  return [
    "",
    title,
    ...missing,
    "",
    "To list what is missing, run from the root of the repository (isaribi does not run these):",
    ...commands,
  ];
}

export function render(x: Answer): string {
  const { name, version, eco } = x.query;
  const asked = `${eco ? `${eco}:` : ""}${name}${version ? `@${version}` : ""}`;
  const lines = [`${clean(asked)}: ${headline(x)}`];
  const unsure = summarize(x).state === "yesDevUnsure";
  for (const e of x.ecosystems) lines.push("", e.eco, ...e.versions.flatMap((v) => versionLines(v, unsure)));
  if (x.ecosystems.some((e) => e.eco === "crates.io"))
    lines.push("", "Cargo.lock also lists optional crates: some may not be built, or only for development.");
  if (x.otherVersions.length)
    lines.push(
      "",
      "Other versions in this repository:",
      ...capped(x.otherVersions, (o) => `${o.eco} ${o.version}`, "  "),
    );
  if (x.outside.length)
    lines.push("", "Outside the product:", ...capped(x.outside, (o) => `${versionOf(o)}  ${o.eco}  ${o.path}`, "  "));
  return [...lines, ...unreadLines(x)].join("\n");
}

/** What the SBOM does not have, because isaribi could not read it. null when there is nothing to say. */
export function notInSbom(a: Analysis): string | null {
  const unread = gaps(a);
  if (!unread.length) return null;
  return [
    "This SBOM is not complete. What is missing:",
    ...unread.slice(0, LIMIT).map(({ path, why, names }) => {
      const reason = why === "no-exact-version" ? "declares, without an exact version" : text.why[why];
      return `  ${clean(`${path}: ${reason}${names.length ? `: ${names.join(", ")}` : ""}`)}`;
    }),
    ...(unread.length > LIMIT
      ? [`  ... and ${unread.length - LIMIT} more (all are in the SBOM as isaribi:notRead)`]
      : []),
  ].join("\n");
}

/** For the questions that cannot be answered (exit code 2). null when the question is fine. */
export function problem(x: Answer): string | null {
  const usage = "Usage: isaribi find [npm:|cargo:|maven:]<package>[@<exact version>]";
  if (x.error === "empty") return usage;
  if (x.error === "range") return `"${clean(x.query.name)}" does not end in an exact version such as 1.2.3.\n${usage}`;
  if (x.error === "partial-version")
    return `Give the full version. In this repository: ${clean(x.otherVersions.map((o) => o.version).join(", "))}`;
  return null;
}
