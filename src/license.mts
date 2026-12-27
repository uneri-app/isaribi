// Licenses as package managers write them, sorted into what an SBOM can hold.
import ids from "spdx-license-ids/index.json" with { type: "json" };
import deprecated from "spdx-license-ids/deprecated.json" with { type: "json" };
import { EXCEPTIONS } from "./spdx-exceptions.mts";

const EXCEPTION = new Set(EXCEPTIONS.map((x) => x.toLowerCase()));
const KNOWN = new Map([...ids, ...deprecated].map((id) => [id.toLowerCase(), id]));

export type License = { id: string } | { expression: string } | { name: string };

/** An SPDX id, an SPDX expression, or else just a name. null when the lockfile says nothing. */
export function licenseOf(text: string | undefined): License | null {
  if (!text) return null;
  const id = KNOWN.get(text.toLowerCase());
  if (id) return { id };
  return isExpression(text) ? { expression: text } : { name: text };
}

// expression = operand (AND | OR) operand ...;  operand = "(" expression ")" | license ["+"] [WITH exception]
function isExpression(text: string): boolean {
  const tokens = text.match(/[()]|[^\s()]+/g) ?? [];
  let i = 0;
  const operand = (): boolean => {
    if (tokens[i] === "(") {
      i++;
      return expression() && tokens[i++] === ")";
    }
    const name = tokens[i++] ?? "";
    if (!KNOWN.has(name.replace(/\+$/, "").toLowerCase()) && !/^LicenseRef-[A-Za-z0-9.-]+$/.test(name)) return false;
    if (tokens[i] !== "WITH") return true;
    i++;
    return EXCEPTION.has((tokens[i++] ?? "").toLowerCase());
  };
  const expression = (): boolean => {
    if (!operand()) return false;
    while (tokens[i] === "AND" || tokens[i] === "OR") {
      i++;
      if (!operand()) return false;
    }
    return true;
  };
  return expression() && i === tokens.length;
}
