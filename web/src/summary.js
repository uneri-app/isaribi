// Puts an answer (answer.js) in the order a reader needs it. It decides nothing about the packages, and has no wording.
import { stronger } from "./answer.js";

const YES = { prod: "yesProd", dev: "yesDev", unknown: "yesUnknown" };
const STATE = { outside: "outside", own: "own", absent: "no" };

export function summarize(x) {
  let state = x.error
    ? "error"
    : (YES[scopeOf(x)] ?? STATE[x.presence] ?? (x.ecosystems.length ? "declared" : "unknown"));
  // "Only in examples" can be said only when the product itself is known
  if (state === "outside" && (x.ecosystems.length || x.unread.some((u) => !u.outside))) state = "outsideUnsure";
  // The same for "only for development"
  if (state === "yesDev" && productHidden(x)) state = "yesDevUnsure";
  if (state === "no" && x.unread.some((u) => u.outside)) state = "noOutsideUnsure";
  // What could not be read is the answer itself here; elsewhere it is a note
  const openNotes = ["unknown", "declared", "outsideUnsure", "yesDevUnsure"].includes(state);
  return {
    state,
    // The state says the use of everything that was found: no need to say it again
    oneUse: x.presence === "present" && new Set(x.ecosystems.flatMap((e) => e.versions.map((v) => v.scope))).size === 1,
    uses: x.ecosystems.map(({ eco, scope, versions }) => ({
      eco,
      scope,
      // Production first: a screen that cuts the list must not cut that
      versions: versions
        .map((v) => ({ version: v.version, spec: v.spec, scope: v.scope }))
        .sort((v, w) => (v.scope === w.scope ? 0 : stronger(v.scope, w.scope) === v.scope ? -1 : 1)),
    })),
    openNotes,
    // Why it could not be confirmed. What is in examples and tests did not decide that
    reasons: openNotes ? x.unread.filter((u) => !u.outside) : [],
    paths: x.ecosystems.flatMap((e) => e.versions).reduce((n, v) => n + v.paths.length, 0),
  };
}

/** A list of the product that could not be read may have the package, for production too. */
export const productHidden = (x) => x.unread.some((u) => !u.outside && u.why !== "declared-not-locked");

/** The strongest scope in the product: prod > unknown > dev. null when nothing in the product matches. */
export const scopeOf = (x) =>
  ["prod", "unknown", "dev"].find((s) => x.presence === "present" && x.ecosystems.some((e) => e.scope === s)) ?? null;

/** What to do about a question that cannot be answered. null when it can be. */
export function advice(x, t) {
  if (!x.error) return null;
  if (x.error === "partial-version") return t.error.partial(x.otherVersions.map((o) => o.version).join(", "));
  return t.error[x.error];
}
