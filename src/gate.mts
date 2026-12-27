// The exit code of `isaribi find` in CI, from the answer alone.
import type { Answer } from "../web/src/answer.js";
import { productHidden } from "../web/src/summary.js";

/** 0: go on. 1: found. 3: could not confirm, which must never look like "not there". */
export function gate(x: Answer, stopOn: "prod" | "any"): 0 | 1 | 3 {
  const has = (scope: string) => x.presence === "present" && x.ecosystems.some((e) => e.scope === scope);
  if (stopOn === "any") {
    if (x.presence === "present" || x.presence === "outside") return 1;
    return x.presence === "unknown" || x.unread.some((u) => u.why !== "declared-not-locked") ? 3 : 0;
  }
  if (has("prod")) return 1;
  // Declared in the product, with a version that is not known
  const undecided = x.presence !== "present" && x.ecosystems.length > 0;
  return x.presence === "unknown" || has("unknown") || undecided || productHidden(x) ? 3 : 0;
}
