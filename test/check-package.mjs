// Checks the package as users get it, on this computer: the answers, the SBOM and the browser pages.
//   npm run build && node test/check-package.mjs isaribi
// Plain JavaScript, so that it also runs on Node 20. The package is copied to a path with a space and a letter outside of ASCII.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const work = mkdtempSync(join(tmpdir(), "isaribi check é "));
const pkg = join(work, "package");
const repo = join(work, "a repository");
let server;
try {
  cpSync(process.argv[2] ?? "isaribi", pkg, { recursive: true });
  const cli = join(pkg, "cli.mjs");
  // The licenses of the bundled packages ask for their text to go with every copy
  const text = (name) => readFileSync(join(pkg, name), "utf8");
  assert.match(text("LICENSE"), /Apache License\s+Version 2\.0/);
  assert.match(text("NOTICE"), /Copyright 2026 uneri-app/);
  const { license, files: shipped } = JSON.parse(text("package.json"));
  assert.equal(license, "Apache-2.0");
  const others = "THIRD-PARTY-LICENSES.txt";
  for (const name of ["LICENSE", "NOTICE", others]) assert.ok(shipped.includes(name), name);
  for (const name of ["yaml", "smol-toml", "spdx-license-ids", "react", "three", "dompurify"])
    assert.match(text(others), new RegExp(`^${name} \\d+\\.\\d+\\.\\d+ `, "m"), name);
  const root = { name: "shop", dependencies: { a: "1.0.0" }, devDependencies: { t: "1.0.0" } };
  const lock = {
    lockfileVersion: 3,
    packages: {
      "": root,
      "node_modules/a": { version: "1.0.0", license: "MIT", dependencies: { b: "2.0.0" } },
      "node_modules/b": { version: "2.0.0" },
      "node_modules/t": { version: "1.0.0", dev: true },
    },
  };
  const files = {
    "web app/package.json": JSON.stringify(root),
    "web app/package-lock.json": JSON.stringify(lock, null, 2).replaceAll("\n", "\r\n"), // as Git may write it on Windows
    "Cargo.toml": '[package]\nname = "m"\nversion = "0.1.0"\n[dependencies]\nserde = "1"\n',
    "Cargo.lock":
      'version = 4\n[[package]]\nname = "m"\nversion = "0.1.0"\ndependencies = ["serde"]\n[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+x"\n',
    "service/pom.xml":
      "<project><groupId>g</groupId><artifactId>s</artifactId><version>1</version><dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13</version><scope>test</scope></dependency></dependencies></project>",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const git = (...args) => {
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
    const r = spawnSync("git", [...id, ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "x");
  git("-c", "tag.gpgsign=false", "tag", "v1");

  const run = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  // The same expected answers on every system, for the files on disk and for a tag
  for (const from of [[], ["--ref", "v1"]]) {
    const scopes = Object.fromEntries(
      ["a", "b@2.0.0", "t", "serde", "junit", "nothing"].map((q) => {
        const x = JSON.parse(run("find", q, "--json", ...from));
        const [e] = x.ecosystems;
        return [
          q,
          [x.presence, e?.versions[0].version, e?.scope, e?.versions[0].paths[0].dir].filter((v) => v !== undefined),
        ];
      }),
    );
    assert.deepEqual(scopes, {
      a: ["present", "1.0.0", "prod", "web app"],
      "b@2.0.0": ["present", "2.0.0", "prod", "web app"],
      t: ["present", "1.0.0", "dev", "web app"],
      serde: ["present", "1.0.0", "prod", ""],
      junit: ["present", "4.13", "dev", "service"],
      nothing: ["unknown"], // Maven has no list of the indirect dependencies
    });
  }
  assert.match(run("find", "b"), /a@1\.0\.0 → b@2\.0\.0/);
  assert.equal(JSON.parse(run("sbom", "--ref", "v1")).metadata.component.version, "v1");

  server = spawn(process.execPath, [cli, "--no-open"], { cwd: repo });
  const url = await new Promise((ok, fail) => {
    server.on("exit", (code) => fail(new Error(`the server stopped with ${code}`)));
    server.stdout.on("data", (d) => {
      const [found] = String(d).match(/http:\/\/[\d.:]+/) ?? [];
      if (found) ok(found);
    });
  });
  const get = async (path) => {
    const r = await fetch(url + path);
    assert.equal(r.status, 200, path);
    return r.text();
  };
  const page = await get("/");
  const assets = [...page.matchAll(/(?:src|href)="\.?(\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  assert.ok(assets.length >= 2, page);
  for (const path of assets) await get(path);
  const [name] = JSON.parse(await get("/generic/index.json"));
  assert.equal(name, "a repository");
  assert.ok(JSON.parse(await get(`/generic/${encodeURIComponent(name)}.json`)).inventory.length);
  assert.equal(JSON.parse(await get("/sbom.spdx.json")).spdxVersion, "SPDX-2.3");
  for (const path of ["/..%2fcli.mjs", "/..%5ccli.mjs", "/%2e%2e/cli.mjs"])
    assert.equal((await fetch(url + path)).status, 404, path);
  console.log(`ok: ${process.platform}, Node ${process.version}`);
} finally {
  if (server) {
    server.removeAllListeners("exit");
    const gone = new Promise((ok) => server.once("exit", ok));
    if (server.kill()) await gone; // Windows cannot remove the directory of a running program
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
