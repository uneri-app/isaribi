// One answer, for people who do not read lockfiles: the answer, the use and the version first, everything else folded.
import { advice, summarize } from "./summary.js";

const LIMIT = 20;
const TOP = 4; // versions shown next to the answer

function List({ items, row, t }) {
  return (
    <ul>
      {items.slice(0, LIMIT).map((x) => (
        <li key={JSON.stringify(x)}>{row(x)}</li>
      ))}
      {items.length > LIMIT ? <li>{t.more(items.length - LIMIT)}</li> : null}
    </ul>
  );
}
const versionText = (v, t) => v.version ?? (v.spec ? t.declaredAs(v.spec) : t.versionUnknown);

/** What could not be read, and the commands that would list it. Also used by the graph. */
export function Unread({ items, t }) {
  const runs = [...new Set(items.slice(0, LIMIT).flatMap((u) => u.run ?? []))];
  if (!items.length) return null;
  return (
    <>
      <List
        t={t}
        items={items}
        row={(u) => (
          <>
            <b>{u.path}</b> {t.why[u.why]}
          </>
        )}
      />
      {runs.length ? (
        <>
          <p>{t.commands}</p>
          <pre>{runs.join("\n")}</pre>
        </>
      ) : null}
    </>
  );
}

function Use({ use, named, said, t }) {
  const mixed = use.versions.some((v) => v.scope !== use.scope);
  const more = use.versions.length - TOP;
  return (
    <>
      {named ? <h2 className="eco">{use.eco}</h2> : null}
      <dl className="use">
        {mixed || said ? null : (
          <div>
            <dt>{t.usedFor}</dt>
            <dd className={use.scope === "unknown" ? "quiet" : undefined}>{t.scope[use.scope]}</dd>
          </div>
        )}
        <div>
          <dt>{t.version}</dt>
          <dd>
            <ul>
              {use.versions.slice(0, TOP).map((v) => (
                <li key={`${v.version} ${v.spec}`}>
                  {versionText(v, t)}
                  {mixed ? <span className="quiet"> {t.scope[v.scope]}</span> : null}
                </li>
              ))}
              {more > 0 ? <li className="quiet">{t.more(more)}</li> : null}
            </ul>
          </dd>
        </div>
      </dl>
    </>
  );
}

function Paths({ x, t }) {
  const rows = x.ecosystems.flatMap((e) => e.versions.map((v) => ({ eco: e.eco, ...v })));
  return rows.map((v) => (
    <section key={`${v.eco} ${v.version} ${v.spec}`}>
      <h2>
        {v.eco} {versionText(v, t)} <span className="quiet">{t.scope[v.scope]}</span>
      </h2>
      {v.paths.length ? (
        <List
          t={t}
          items={v.paths}
          row={(p) => (
            <>
              <b>{p.pkg}</b> ({p.dir || t.root}){p.via ? ` ${t.through(p.via)}` : ""}: {p.path.join(" → ")}
            </>
          )}
        />
      ) : (
        <p>{t.noPath}</p>
      )}
    </section>
  ));
}

const DAY = { year: "numeric", month: "short", day: "numeric" };
const inWords = (time, lang) =>
  new Intl.DateTimeFormat(lang, { ...DAY, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(
    new Date(time),
  );
function source(a, t, lang) {
  if (!a.head) return t.onDiskNoCommit(a.repo);
  // The day as the commit has it, not moved to the time zone of the browser
  const day = new Intl.DateTimeFormat(lang, { ...DAY, timeZone: "UTC" }).format(new Date(a.date));
  if (a.source === "worktree") return t.onDisk(a.repo, a.head, day);
  return a.ref && !a.commit.startsWith(a.ref) ? t.atRef(a.repo, a.ref, a.head, day) : t.atCommit(a.repo, a.head, day);
}

export function Result({ x, a, t, lang }) {
  const s = summarize(x);
  const { version, eco } = x.query;
  const name = `${eco ? `${eco}:` : ""}${x.query.name}`;
  const found = s.uses.length > 0;
  const notes = x.unread.filter((u) => !s.reasons.includes(u));
  const places = [...new Map(x.outside.map((o) => [`${o.eco} ${versionText(o, t)}`, o])).values()];
  return (
    <>
      <section className={`answer ${s.state.startsWith("yes") ? "yes" : s.state}`}>
        <p className="asked">{version ? `${name}@${version}` : name}</p>
        <h1>{t.state[s.state]}</h1>
        {x.error ? <p className="advice">{advice(x, t)}</p> : null}
        {s.uses.map((u) => (
          <Use key={u.eco} use={u} named={s.uses.length > 1} said={s.oneUse} t={t} />
        ))}
        {places.length && !found ? (
          <dl className="use">
            <div>
              <dt>{t.version}</dt>
              <dd>
                <List t={t} items={places} row={(o) => `${versionText(o, t)} (${o.eco})`} />
              </dd>
            </div>
          </dl>
        ) : null}
        {!x.error && x.otherVersions.length ? (
          <dl className="use">
            <div>
              <dt>{t.otherVersions}</dt>
              <dd>
                <List t={t} items={x.otherVersions} row={(o) => `${o.version} (${o.eco})`} />
              </dd>
            </div>
          </dl>
        ) : null}
        {s.reasons.length ? (
          <div className="because">
            <h2>{t.because}</h2>
            <Unread items={s.reasons} t={t} />
          </div>
        ) : null}
        <p className="source">
          {source(a, t, lang)} {t.checkedAt(inWords(a.analyzedAt, lang))}
        </p>
        <div className="horizon" aria-hidden="true" />
      </section>
      <div className="more">
        {found ? (
          <details>
            <summary>{t.paths(s.paths)}</summary>
            <Paths x={x} t={t} />
            {x.ecosystems.some((e) => e.eco === "crates.io") ? <p>{t.cargoNote}</p> : null}
          </details>
        ) : null}
        {x.outside.length ? (
          <details>
            <summary>{t.outside(x.outside.length)}</summary>
            <List
              t={t}
              items={x.outside}
              row={(o) => (
                <>
                  <b>{versionText(o, t)}</b> ({o.eco}) {o.path}
                </>
              )}
            />
          </details>
        ) : null}
        {notes.length ? (
          <details>
            <summary>{t.notCovered(notes.length)}</summary>
            <Unread items={notes} t={t} />
          </details>
        ) : null}
        {/* The same reading of the repository as the answer above */}
        <p className="save">
          {t.saveSbom}{" "}
          <a href="./sbom.cdx.json" download>
            CycloneDX
          </a>{" "}
          <a href="./sbom.spdx.json" download>
            SPDX
          </a>
        </p>
      </div>
    </>
  );
}
