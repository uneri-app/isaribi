// The command line, meant for the scripts of a package.json:
//   "deps": "isaribi"            starts a local server and opens the browser
//   "deps:find": "isaribi find"  answers in the terminal (npm run deps:find -- regex)
//   "sbom": "isaribi sbom -o sbom.cdx.json"  writes an SBOM
// Reads only manifests and lockfiles. Sends nothing anywhere; the server listens on 127.0.0.1 only.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { gate } from "./gate.mts";
import { analyze } from "./generic.mts";
import { toCycloneDX } from "./sbom-export.mts";
import { type SbomModel, sbomModel } from "./sbom-model.mts";
import { toSpdx } from "./sbom-spdx.mts";
import { readOptions, USAGE } from "./options.mts";
import { notInSbom, problem, render } from "./answer-text.mts";
import { answer } from "../web/src/answer.js";

const TOOL = { name: "isaribi", version: process.env.ISARIBI_VERSION ?? "0.0.0-spike" };
// Next to the bundle when installed, web/dist/ in this repository
const DIST =
  [new URL("./web/", import.meta.url), new URL("../web/dist/", import.meta.url)]
    .map((u) => fileURLToPath(u))
    .find((p) => existsSync(join(p, "index.html"))) ?? fileURLToPath(new URL("./web/", import.meta.url));
const stop = (e: unknown): never => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
};
const attempt = <T,>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    return stop(e);
  }
};
const o = attempt(() => {
  try {
    return readOptions(process.argv.slice(2));
  } catch (e) {
    throw new Error(`${(e as Error).message}\nRun isaribi --help to see how to use it.`);
  }
});
if (o.help) {
  console.log(USAGE);
  process.exit(0);
}
const cmd = o.command;

const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) stop("Run isaribi inside a git repository.");
const repo = top.stdout.trim();
const t0 = Date.now();
const a = attempt(() => analyze(repo, o.ref === undefined ? { source: o.head ? "head" : "worktree" } : { ref: o.ref }));
const from = a.source === "worktree" ? "files on disk" : a.ref ? `${a.ref}, commit ${a.head}` : `commit ${a.head}`;
const note = `${a.repo}: ${a.pkgs.length} packages, ${a.locks.filter((l) => l.ok).length} lockfiles (${from}, ${Date.now() - t0} ms)`;

// `isaribi sbom | head`: the reader closes the pipe before the end
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code !== "EPIPE") throw e;
  process.exit();
});

const FORMATS = {
  cyclonedx: { name: "CycloneDX 1.7", make: toCycloneDX },
  spdx: { name: "SPDX 2.3", make: toSpdx },
};
const sbom = (m: SbomModel, format: keyof typeof FORMATS) =>
  `${JSON.stringify(FORMATS[format].make(m, TOOL), null, 2)}\n`;

if (cmd === "sbom") {
  const m = sbomModel(a, { author: o.author });
  const out = o.output;
  const text = sbom(m, o.format);
  if (out) {
    attempt(() => writeFileSync(out, text));
    const dev = m.parts.filter((p) => p.scope === "dev").length;
    console.error(
      `${note}\nWrote the SBOM (${FORMATS[o.format].name}) to ${out}: ${m.parts.length} components, ${dev} of them for development and tests only`,
    );
  } else process.stdout.write(text);
  if (!o.author) console.error("The SBOM does not say who made it. Name the organization with --author.");
  const missing = notInSbom(a);
  if (missing) console.error(missing);
} else if (cmd === "find") {
  const x = answer(a, o.query);
  if (o.json)
    process.stdout.write(
      `${JSON.stringify({ repo: a.repo, commit: a.commit, ref: a.ref, source: a.source, ...x }, null, 2)}\n`,
    );
  const wrong = problem(x);
  if (wrong) {
    console.error(wrong);
    process.exitCode = 2;
  } else {
    if (!o.json) console.log(`${note}\n\n${render(x)}`);
    const stopOn = o["fail-on-prod"] ? "prod" : o["fail-on-any"] ? "any" : null;
    const code = stopOn ? gate(x, stopOn) : 0;
    if (code) {
      const found = stopOn === "prod" ? "production uses it" : "it is in this repository";
      const unsure = stopOn === "prod" ? "that production does not use it" : "that it is not in this repository";
      console.error(`\n--fail-on-${stopOn}: ${code === 1 ? found : `could not confirm ${unsure}`} (exit code ${code})`);
      process.exitCode = code;
    }
  }
} else {
  if (!existsSync(join(DIST, "index.html"))) {
    console.error(`The browser build is missing: ${DIST}`);
    process.exit(2);
  }
  const json = JSON.stringify({ ...a, facts: undefined, analyzedAt: new Date(t0).toISOString() });
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
  };
  const server = createServer((req, res) => {
    let url: URL;
    let file: string;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
      file = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    if (url.pathname === "/generic/index.json") {
      res.writeHead(200, { "content-type": types[".json"] });
      return res.end(JSON.stringify([a.repo]));
    }
    if (url.pathname === `/generic/${encodeURIComponent(a.repo)}.json` || url.pathname === `/generic/${a.repo}.json`) {
      res.writeHead(200, { "content-type": types[".json"] });
      return res.end(json);
    }
    const saved = { "/sbom.cdx.json": "cyclonedx", "/sbom.spdx.json": "spdx" } as const;
    const format = saved[url.pathname as keyof typeof saved];
    if (format) {
      const name = [a.repo, a.tag]
        .filter(Boolean)
        .join("-")
        .replace(/[^\w.-]/g, "_");
      res.writeHead(200, {
        "content-type": types[".json"],
        "content-disposition": `attachment; filename="${name}${url.pathname.replace("/sbom", ".sbom")}"`,
      });
      return res.end(sbom(sbomModel(a, { author: o.author }), format));
    }
    const path = normalize(join(DIST, file === "/" ? "index.html" : file));
    if (!path.startsWith(DIST) || !existsSync(path) || statSync(path).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    res.end(readFileSync(path));
  });
  server.listen(o.port, "127.0.0.1", () => {
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : o.port}/?find`;
    console.log(
      `${note}\nServing ${url} (?graph for the 3D graph, /sbom.cdx.json for the SBOM). Press Ctrl+C to stop.`,
    );
    if (!o["no-open"]) {
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
      spawn(opener, process.platform === "win32" ? ["/c", "start", "", url] : [url], {
        detached: true,
        stdio: "ignore",
      })
        .on("error", () => console.error("Could not open a browser. Open the address above yourself."))
        .unref();
    }
  });
}
