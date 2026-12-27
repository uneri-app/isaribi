// The answer as a 3D graph of the repository (3d-force-graph, MIT). The packages of the repository are a faint cloud. Only the
// paths to the asked package are lit, with lights that move along them. The answer itself is in the column on the right.
import ForceGraph3D from "3d-force-graph";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { answer, stronger, toHits } from "./answer.js";
import { loadAnalysis } from "./load.js";
import { pickLocale } from "./locale.js";
import { locales } from "./locales.js";
import { Unread } from "./Result.jsx";
import { advice, productHidden, scopeOf, summarize } from "./summary.js";
import { nameOf, verOf } from "./reach.js";

const FONT = "Noto Sans CJK JP, Noto Sans JP, sans-serif";
const C = {
  target: "#ff6b5e",
  prod: "#7fe3ff",
  dev: "#f2b45a",
  ext: "#9fb6c8",
  idle: "#2f5d78",
  via: "#5fd1b3",
};
const GROUP_HUES = [196, 168, 210, 150, 230, 185, 140, 250];

// A name next to a node: a sprite drawn on a canvas
function label(text, color, size = 11) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  const px = 48;
  g.font = `700 ${px}px ${FONT}`;
  c.width = Math.ceil(g.measureText(text).width) + 24;
  c.height = px + 20;
  g.font = `700 ${px}px ${FONT}`;
  g.fillStyle = "rgba(4,19,31,0.55)";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = color;
  g.textBaseline = "middle";
  g.fillText(text, 12, c.height / 2 + 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false, transparent: true }));
  s.scale.set((size * c.width) / c.height, size, 1);
  return s;
}

const at = (sprite, y) => {
  sprite.position.set(0, y, 0);
  return sprite;
};

// Above MANY matches, the matching packages are put together by top folder. A folder with more than SPLIT of them is divided by
// the first two words of the name (biome_css_parser: biome_css)
const MANY = 24,
  SPLIT = 12;
function clusterOf(hits) {
  if (hits.length <= MANY) return new Map();
  const top = (h) => h.pkg.dir.split("/")[0] || "/";
  const count = new Map();
  for (const h of hits) count.set(top(h), (count.get(top(h)) ?? 0) + 1);
  const key = (h) =>
    count.get(top(h)) > SPLIT ? `${top(h)}/${h.pkg.name.split(/[_-]/).slice(0, 2).join("_")}` : top(h);
  const groups = new Map();
  for (const h of hits) groups.set(key(h), [...(groups.get(key(h)) ?? []), h]);
  const out = new Map();
  for (const [k, hs] of groups) if (hs.length > 1) for (const h of hs) out.set(h.pkg.id, k);
  return out;
}

// A package that has several matching versions is one node, drawn for the strongest scope
const RANK = { prod: 2, unknown: 1, dev: 0 };
function onePerPkg(hits) {
  const best = new Map();
  for (const h of hits) if (!(RANK[best.get(h.pkg.id)?.scope] >= RANK[h.scope])) best.set(h.pkg.id, h);
  return [...best.values()];
}
const colorOf = (scope) => (scope === "unknown" ? C.ext : C[scope]);

function buildGraph(a, hits, expanded) {
  const main = onePerPkg(hits);
  const nodes = new Map(),
    links = [];
  const cluster = clusterOf(main);
  const cid = (h) => {
    const k = cluster.get(h.pkg.id);
    return k && !expanded.has(k) ? `cl:${k}` : null;
  };
  const groups = [...new Set(a.pkgs.map((p) => p.dir.split("/")[0] || "/"))];
  const hitBy = new Map(main.map((h) => [h.pkg.id, h]));
  // All packages of the repository
  for (const p of a.pkgs) {
    const h = hitBy.get(p.id);
    if (h && cid(h)) continue; // drawn as part of its group
    const g = p.dir.split("/")[0] || "/";
    nodes.set(p.id, {
      id: p.id,
      kind: "pkg",
      name: p.name,
      dir: p.dir,
      group: g,
      hue: GROUP_HUES[groups.indexOf(g) % GROUP_HUES.length],
      files: p.files,
      hit: h?.scope ?? null,
      pkg: p,
    });
  }
  // The groups
  for (const h of main) {
    const id = cid(h);
    if (!id) continue;
    const n = nodes.get(id) ?? {
      id,
      kind: "cluster",
      key: id.slice(3),
      name: id.slice(3),
      members: [],
      prod: 0,
      unknown: 0,
      dev: 0,
      files: 0,
    };
    n.members.push(h);
    n[h.scope]++;
    n.files += h.pkg.files;
    n.hit = ["prod", "unknown", "dev"].find((s) => n[s]);
    n.name = `${n.key} (${n.members.length})`;
    nodes.set(id, n);
  }
  for (const p of a.pkgs)
    for (const e of p.internal)
      if (nodes.has(e.to)) links.push({ source: p.id, target: e.to, kind: "internal", lit: false });
  // The paths: a package of the repository, the external packages on the way, the asked package.
  // A line that is part of several paths is drawn for the strongest scope
  const light = (source, target, kind, scope) => {
    const l = links.find((x) => x.source === source && x.target === target);
    if (l) l.lit = stronger(l.lit, scope);
    else links.push({ source, target, kind, lit: scope });
  };
  for (const h of hits) {
    const src = cid(h) ?? h.pkg.id;
    if (h.via) {
      const l = links.find((x) => x.source === h.pkg.id && x.target === h.via.id);
      if (l) l.lit = stronger(l.lit, h.scope);
      if (cid(h)) {
        const viaId = hits.find((x) => x.pkg.id === h.via.id);
        const t = viaId ? (cid(viaId) ?? h.via.id) : h.via.id;
        if (t !== src) light(src, t, "internal", h.scope);
      }
      continue;
    }
    let prev = src;
    h.path.forEach((x, i) => {
      const last = i === h.path.length - 1;
      const id = `ext:${x}`;
      if (!nodes.has(id))
        nodes.set(id, { id, kind: last ? "target" : "ext", name: last ? `${nameOf(x)} ${verOf(x)}` : x, ext: x });
      light(prev, id, "path", h.scope);
      prev = id;
    });
  }
  return { nodes: [...nodes.values()], links: links.filter((l) => nodes.has(l.source) && nodes.has(l.target)) };
}

export function Graph3D() {
  const p = new URLSearchParams(location.search);
  const [q, setQ] = useState(p.get("q") ?? "");
  const [query, setQuery] = useState(p.get("q") ?? "");
  const [a, setA] = useState(null);
  const [failed, setFailed] = useState(false);
  const lang = pickLocale(Object.keys(locales), document.cookie);
  const t = locales[lang].text;
  const [sel, setSel] = useState(null);
  const [expanded, setExpanded] = useState(new Set());
  const host = useRef(null);
  const fg = useRef(null);
  useEffect(() => {
    loadAnalysis().then(setA, () => setFailed(true));
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const x = useMemo(() => (a && query.trim() ? answer(a, query) : null), [a, query]);
  const hits = useMemo(() => (x ? toHits(x, a) : []), [a, x]);
  const data = useMemo(() => (a ? buildGraph(a, hits, expanded) : null), [a, hits, expanded]);

  useEffect(() => {
    if (!data) return;
    const el = host.current;
    const G = new ForceGraph3D(el, { controlType: "orbit" })
      .width(el.clientWidth)
      .height(el.clientHeight)
      .backgroundColor("#04131f")
      .showNavInfo(false)
      .nodeRelSize(3)
      .nodeVal((n) =>
        n.kind === "cluster"
          ? 6 + n.members.length * 2
          : n.kind === "target"
            ? 40
            : n.kind === "pkg"
              ? 1 + Math.sqrt(n.files || 1) * (n.hit ? 0.9 : 0.35)
              : 2,
      )
      .nodeColor((n) =>
        n.kind === "target" ? C.target : n.kind === "ext" ? C.ext : n.hit ? colorOf(n.hit) : `hsl(${n.hue},45%,32%)`,
      )
      .nodeOpacity(0.92)
      .nodeResolution(16)
      .nodeLabel(
        (n) =>
          `<div style="font-family:${FONT};font-size:13px;padding:4px 8px;background:#04131fdd;border:1px solid #2f5d78;border-radius:4px;color:#eaf6fb">${describe(n, t.graph)}</div>`,
      )
      .nodeThreeObjectExtend(true)
      .nodeThreeObject((n) => {
        if (n.kind === "target") return at(label(n.name, C.target, 9), 13);
        if (n.kind === "cluster") return at(label(n.name, colorOf(n.hit), 7), 10 + Math.sqrt(n.members.length) * 2);
        if (n.kind === "pkg" && n.hit) return at(label(n.name, colorOf(n.hit), 5), 8);
        return null;
      })
      .linkColor((l) => (l.lit ? colorOf(l.lit) : "#1d4a63"))
      .linkOpacity(0.5)
      .linkWidth((l) => (l.kind === "path" ? (l.lit === "prod" ? 1.6 : 0.8) : l.lit ? 1 : 0.2))
      .linkDirectionalParticles((l) =>
        l.kind === "path" || (l.kind === "internal" && l.lit) ? (l.lit === "prod" ? 4 : 2) : 0,
      )
      .linkDirectionalParticleWidth((l) => (l.lit === "prod" ? 2.4 : 1.6))
      .linkDirectionalParticleSpeed(0.006)
      .linkDirectionalParticleColor((l) => (l.lit === "dev" ? C.dev : "#ffffff"))
      .onNodeClick((n) => {
        if (n.kind === "cluster") {
          setExpanded((s) => new Set([...s, n.key]));
          return;
        }
        setSel(n);
        const d = 90,
          r = 1 + d / Math.hypot(n.x || 1, n.y || 1, n.z || 1);
        G.cameraPosition({ x: n.x * r, y: n.y * r, z: n.z * r }, n, 1200);
      })
      .onBackgroundClick(() => setSel(null))
      .graphData(data);
    G.d3Force("charge").strength(-60);
    G.d3Force("link").distance((l) => (l.kind === "internal" ? 40 : 28));
    const bloom = new UnrealBloomPass(new THREE.Vector2(el.clientWidth, el.clientHeight), 0.9, 0.5, 0.35);
    G.postProcessingComposer().addPass(bloom);
    G.postProcessingComposer().addPass(new OutputPass()); // back to the colors of the display, or dark ones turn whitish
    // A transparent background would turn whitish as well
    G.scene().background = new THREE.Color("#04131f");
    // Once the layout is still, move to where the lit paths fit the view and turn slowly, until someone takes hold of it
    let angle = 0,
      spin = false,
      dist = 420,
      fitted = false;
    const ctl = G.controls();
    ctl.addEventListener?.("start", () => {
      spin = false;
    });
    G.onEngineStop(() => {
      if (fitted) return;
      fitted = true;
      const lit = (n) => n.kind !== "pkg" || n.hit;
      G.zoomToFit(800, 110, data.nodes.some((n) => n.kind !== "pkg") ? lit : () => true);
      setTimeout(() => {
        const c = G.camera().position;
        dist = Math.hypot(c.x, c.z) || dist;
        angle = Math.atan2(c.x, c.z);
        spin = true;
      }, 900);
    });
    G.cooldownTicks(120);
    const timer = setInterval(() => {
      if (!spin) return;
      angle += 0.002;
      const y = G.camera().position.y;
      G.cameraPosition({ x: dist * Math.sin(angle), y, z: dist * Math.cos(angle) });
    }, 30);
    const onResize = () => G.width(el.clientWidth).height(el.clientHeight);
    addEventListener("resize", onResize);
    fg.current = G;
    return () => {
      clearInterval(timer);
      removeEventListener("resize", onResize);
      G._destructor?.();
      el.innerHTML = "";
    };
  }, [data, t]);

  const run = (next) => {
    setQuery(next);
    setExpanded(new Set());
    history.replaceState(null, "", `?graph&q=${encodeURIComponent(next)}`);
  };
  const scope = x ? scopeOf(x) : null;
  const color =
    scope === "prod"
      ? "#ff8a7a"
      : (scope === "dev" && !productHidden(x)) || x?.presence === "outside"
        ? C.dev
        : x?.presence === "absent"
          ? "#7fd8b4"
          : "#9fb6c8";
  const prod = hits.filter((h) => h.scope === "prod"),
    unknown = hits.filter((h) => h.scope === "unknown"),
    dev = hits.filter((h) => h.scope === "dev");
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        display: "grid",
        gridTemplateColumns: "1fr 360px",
        background: "#04131f",
        color: "#eaf6fb",
        fontFamily: FONT,
      }}
    >
      <div style={{ position: "relative", minWidth: 0 }}>
        <div ref={host} style={{ position: "absolute", inset: 0 }} />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(q);
          }}
          style={{ position: "absolute", left: 20, top: 18, display: "flex", gap: 8, zIndex: 2 }}
        >
          <input
            aria-label={t.label}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t.placeholder}
            style={{
              width: 260,
              fontFamily: FONT,
              fontSize: 16,
              padding: "8px 12px",
              background: "#0b2a3d",
              color: "#eaf6fb",
              border: "1px solid #4aa6c2",
              borderRadius: 8,
            }}
          />
          <button
            type="submit"
            style={{
              fontFamily: FONT,
              fontSize: 15,
              padding: "0 16px",
              border: 0,
              borderRadius: 8,
              background: "#4aa6c2",
              color: "#04131f",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {t.check}
          </button>
        </form>
        <ul
          style={{
            position: "absolute",
            left: 20,
            bottom: 16,
            margin: 0,
            padding: "8px 12px",
            listStyle: "none",
            fontSize: 12,
            lineHeight: 1.8,
            background: "#04131fcc",
            border: "1px solid #1d4a63",
            borderRadius: 6,
            zIndex: 2,
          }}
        >
          {[
            [C.target, t.graph.legend.target],
            [C.prod, t.graph.legend.prod],
            [C.dev, t.graph.legend.dev],
            [C.ext, t.graph.legend.ext],
            ["#ffffff", t.graph.legend.cluster],
            ["#2f5d78", t.graph.legend.idle],
          ].map(([c, what]) => (
            <li key={what}>
              <span
                style={{
                  display: "inline-block",
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  background: c,
                  marginRight: 8,
                }}
              />
              {what}
            </li>
          ))}
          <li style={{ color: "#9fb6c8" }}>{t.graph.hint}</li>
        </ul>
      </div>
      <aside
        style={{
          background: "#071e2e",
          borderLeft: "1px solid #1d4a63",
          padding: "20px 22px",
          overflow: "auto",
          fontSize: 13.5,
          lineHeight: 1.7,
        }}
      >
        <h1 style={{ fontSize: 15, margin: 0, color: "#9fb6c8", fontWeight: 400 }}>
          {x ? t.graph.title(query, a.repo) : t.title}
        </h1>
        {x ? (
          <p style={{ fontSize: 19, fontWeight: 700, color, margin: "6px 0 4px" }}>
            {advice(x, t) ?? t.state[summarize(x).state]}
          </p>
        ) : (
          <p>{failed ? t.loadFailed : a ? t.empty : t.loading}</p>
        )}
        {x ? <Unread items={summarize(x).reasons} t={t} /> : null}
        {data?.nodes.some((n) => n.kind === "cluster") ? (
          <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "#9fb6c8" }}>
            {t.graph.grouped(hits.length, data.nodes.filter((n) => n.kind === "cluster").length)}{" "}
            {expanded.size ? (
              <button
                type="button"
                onClick={() => setExpanded(new Set())}
                style={{
                  font: "inherit",
                  color: "#7fe3ff",
                  background: "none",
                  border: 0,
                  padding: 0,
                  cursor: "pointer",
                  textDecoration: "underline",
                }}
              >
                {t.graph.regroup}
              </button>
            ) : null}
          </p>
        ) : null}
        {prod.length ? <Paths title={t.graph.paths.prod(prod.length)} hits={prod} t={t} /> : null}
        {unknown.length ? <Paths title={t.graph.paths.unknown(unknown.length)} hits={unknown} t={t} /> : null}
        {dev.length ? <Paths title={t.graph.paths.dev(dev.length)} hits={dev} t={t} dim /> : null}
        {sel ? (
          <section
            style={{ marginTop: 16, padding: "10px 12px", background: "#0b2a3d", borderLeft: "3px solid #ffd166" }}
          >
            <b>{sel.name}</b>
            <div style={{ color: "#9fb6c8" }}>
              {sel.kind === "pkg"
                ? `${sel.dir || t.graph.root}: ${t.graph.pkg(sel.files, sel.pkg.internal.length, sel.pkg.direct.length)}`
                : sel.kind === "target"
                  ? t.graph.target
                  : t.graph.external}
            </div>
          </section>
        ) : null}
        <p style={{ marginTop: 18, fontSize: 12, color: "#7f9aab" }}>{t.graph.note}</p>
      </aside>
    </div>
  );
}

// Names come from the repository, and the tooltip is HTML
const asText = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function describe(n, t) {
  const more = (text) => `<br><span style="color:#9fb6c8">${asText(text)}</span>`;
  if (n.kind === "cluster") return asText(`${n.key}: ${t.cluster(n.members.length, n.prod, n.dev)}`) + more(t.open);
  return asText(n.name) + (n.kind === "pkg" ? more(`${n.dir || t.root}, ${t.files(n.files)}`) : "");
}

function Paths({ title, hits, t, dim }) {
  return (
    <>
      <h2 style={{ fontSize: 14, margin: "16px 0 4px", color: dim ? C.dev : "#eaf6fb" }}>{title}</h2>
      <ul style={{ margin: 0, paddingLeft: "1.1em", color: dim ? "#c9b48e" : undefined }}>
        {hits.slice(0, 8).map((h) => (
          <li key={`${h.pkg.id} ${h.path.at(-1)}`}>
            <b>{h.pkg.name}</b>
            {h.via ? ` (${t.through(h.via.name)})` : ""}: {h.path.join(" → ")}
          </li>
        ))}
        {hits.length > 8 ? <li>{t.more(hits.length - 8)}</li> : null}
      </ul>
    </>
  );
}
