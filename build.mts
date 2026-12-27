// Makes the package (isaribi/): the CLI bundled into one file, so that it has no dependencies, and the browser pages.
import { build } from "esbuild";
import { chmodSync, cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const OUT = at("./isaribi/");

interface Bundled {
  name: string;
  version: string;
  identifier: string | null;
  text: string | null;
}
/** The package a bundled file comes from. null for the source of isaribi. */
function packageOf(file: string): Bundled | null {
  const [root] = file.match(/^.*node_modules\/(@[^/]+\/)?[^/]+/) ?? [];
  if (!root) return null;
  const { name, version, license } = JSON.parse(readFileSync(at(`./${root}/package.json`), "utf8"));
  const own = readdirSync(at(`./${root}`)).find((f) => /^licen[sc]e(\.\w+)?$/i.test(f));
  return { name, version, identifier: license, text: own ? readFileSync(at(`./${root}/${own}`), "utf8") : null };
}
/** The licenses of everything bundled. Stops the build when a text that has to go with the copy is missing. */
function thirdParty(packages: Bundled[]): string {
  const all = [...new Map(packages.map((p) => [`${p.name}@${p.version}`, p])).values()];
  const missing = all.filter((p) => !p.text && p.identifier !== "CC0-1.0"); // CC0 asks for nothing
  if (missing.length) throw new Error(`no license text: ${missing.map((p) => p.name).join(", ")}`);
  const entries = all
    .sort((x, y) => (x.name < y.name ? -1 : 1))
    .map((p) => [`${p.name} ${p.version} (${p.identifier})`, p.text?.replaceAll("\r\n", "\n").trim()]);
  const line = `\n\n${"-".repeat(80)}\n\n`;
  return `isaribi includes the packages below, each under its own license.${line}${entries
    .map((e) => e.filter(Boolean).join("\n\n"))
    .join(line)}\n`;
}

const web = spawnSync(process.execPath, [at("./web/node_modules/vite/bin/vite.js"), "build"], {
  cwd: at("./web/"),
  stdio: "inherit",
});
if (web.status !== 0) process.exit(1);
rmSync(`${OUT}web`, { recursive: true, force: true });
rmSync(`${OUT}cli.mjs`, { force: true });
cpSync(at("./web/dist/"), `${OUT}web`, { recursive: true });
const webLicenses: Bundled[] = JSON.parse(readFileSync(`${OUT}web/licenses.json`, "utf8"));
rmSync(`${OUT}web/licenses.json`);
const version = JSON.parse(readFileSync(`${OUT}package.json`, "utf8")).version;
const { metafile } = await build({
  entryPoints: [at("./src/cli.mts")],
  outfile: `${OUT}cli.mjs`,
  absWorkingDir: at("./"), // the paths in the metafile start here
  bundle: true,
  metafile: true,
  platform: "node",
  format: "esm",
  target: "node20",
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
  },
  define: { "process.env.ISARIBI_VERSION": JSON.stringify(version) },
  logLevel: "info",
});
const cliLicenses = Object.keys(metafile.inputs).flatMap((file) => packageOf(file) ?? []);
writeFileSync(`${OUT}THIRD-PARTY-LICENSES.txt`, thirdParty([...cliLicenses, ...webLicenses]));
for (const file of ["LICENSE", "NOTICE", "README.md"]) cpSync(at(`./${file}`), `${OUT}${file}`);
chmodSync(`${OUT}cli.mjs`, 0o755);
console.log(`built ${OUT}`);
