// The command line, read strictly: whatever isaribi does not understand is refused, never ignored.
import { parseArgs } from "node:util";

export const USAGE = `isaribi: is this package in the repository, in which version, for production or development only?

  isaribi                      open the answer in the browser
  isaribi find <package>       answer in the terminal, such as: isaribi find axios@1.14.1
  isaribi sbom                 write a software bill of materials (SBOM)

Options
  --ref <tag or commit>        read the repository as it was there, without checking it out
  --head                       the same as --ref HEAD
                               without either, isaribi reads the files on disk
  --help                       show this text

find
  --json                       print the answer as JSON
  --fail-on-prod               for CI: exit with 1 when production uses it
  --fail-on-any                for CI: exit with 1 when it is there at all, also for development, tests or examples
  npm:, cargo:, maven:         in front of the package, to ask about that ecosystem only: npm:semver

sbom
  --format <name>              cyclonedx (1.7, the default) or spdx (2.3)
  --author <name>              the organization that makes the SBOM, to be named in it
  -o, --output <file>          write to a file instead of the terminal

browser
  --port <number>              use this port
  --no-open                    do not open the browser
  --author <name>              the organization to name in the SBOMs saved from the browser

Exit codes
  0  done; with --fail-on-prod or --fail-on-any, not found
  1  found by --fail-on-prod or --fail-on-any
  2  isaribi could not do what was asked
  3  --fail-on-prod or --fail-on-any could not confirm that it is not there`;

const OPTIONS = {
  ref: { type: "string" },
  head: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  json: { type: "boolean" },
  "fail-on-prod": { type: "boolean" },
  "fail-on-any": { type: "boolean" },
  output: { type: "string", short: "o" },
  format: { type: "string" },
  author: { type: "string" },
  port: { type: "string" },
  "no-open": { type: "boolean" },
} as const;
const ANYWHERE = ["ref", "head", "help"];
const ONLY = {
  find: ["json", "fail-on-prod", "fail-on-any"],
  sbom: ["format", "author", "output"],
  open: ["author", "port", "no-open"],
};
export type Command = keyof typeof ONLY;

/** Throws an Error whose message is for the user. */
export function readOptions(args: string[]) {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true, strict: true });
  const [first, ...rest] = positionals;
  if (first !== undefined && !(first in ONLY)) throw new Error(`Unknown command: ${first}`);
  const command = (first ?? "open") as Command;
  for (const [name, value] of Object.entries(values)) {
    if (![...ANYWHERE, ...ONLY[command]].includes(name)) throw new Error(`--${name} does not go with ${command}`);
    if (value === "") throw new Error(`--${name} needs a value`);
  }
  const format = values.format ?? "cyclonedx";
  if (format !== "cyclonedx" && format !== "spdx") throw new Error(`Unknown format: ${format}. Use cyclonedx or spdx`);
  const extra = command === "find" ? rest.slice(1) : rest;
  if (extra.length) throw new Error(`One thing too many: ${extra.join(" ")}`);
  if (values.ref !== undefined && values.head) throw new Error("Use either --ref or --head");
  if (values["fail-on-prod"] && values["fail-on-any"]) throw new Error("Use either --fail-on-prod or --fail-on-any");
  const port = Number(values.port ?? 0);
  if (!/^\d+$/.test(values.port ?? "0") || port > 65535) throw new Error(`Not a port: ${values.port}`);
  return { ...values, format: format as "cyclonedx" | "spdx", command, port, query: rest[0] ?? "" };
}
