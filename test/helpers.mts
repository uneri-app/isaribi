// Throwaway git repositories for the tests. Every directory is removed when the process ends.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "../src/generic.mts";

const made: string[] = [];
process.on("exit", () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => {
  const id = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
  const r = spawnSync("git", [...id, ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

export function repo(files: Record<string, string>, opts: { commit?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "isaribi-test-"));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "init", "-q");
  if (opts.commit ?? true) {
    git(dir, "add", "-A", "-f");
    git(dir, "commit", "-q", "-m", "fixture");
  }
  return dir;
}

export const npmLock = (packages: Record<string, object>) => JSON.stringify({ lockfileVersion: 3, packages });

/** Also reads the formats that isaribi does not call supported yet, for the tests of those readers. */
export const analyzeEvery: typeof analyze = (dir, opts) => analyze(dir, { ...opts, everyFormat: true });
