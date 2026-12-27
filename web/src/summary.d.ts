import type { Answer, Scope } from "./answer.js";
export interface Summary {
  state:
    | "yesProd"
    | "yesDev"
    | "yesDevUnsure"
    | "yesUnknown"
    | "outside"
    | "outsideUnsure"
    | "own"
    | "no"
    | "noOutsideUnsure"
    | "unknown"
    | "declared"
    | "error";
  uses: { eco: string; scope: Scope; versions: { version: string | null; spec: string | null; scope: Scope }[] }[];
  oneUse: boolean;
  openNotes: boolean;
  reasons: Answer["unread"];
  paths: number;
}
export function summarize(x: Answer): Summary;
export function productHidden(x: Answer): boolean;
export function scopeOf(x: Answer): Scope | null;
