// The first screen: enter a package, get the answer for the repository isaribi was started in.
import { useEffect, useMemo, useState } from "react";
import { answer } from "./answer.js";
import "./find.css";
import { loadAnalysis } from "./load.js";
import { localeCookie, pickLocale } from "./locale.js";
import { locales } from "./locales.js";
import { Result } from "./Result.jsx";
import { summarize } from "./summary.js";

export function Find() {
  const [analysis, setAnalysis] = useState(null);
  const [failed, setFailed] = useState(false);
  const [lang, setLang] = useState(() => pickLocale(Object.keys(locales), document.cookie));
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get("q") ?? "");
  const [typed, setTyped] = useState(query);
  const t = locales[lang].text;
  useEffect(() => {
    loadAnalysis().then(setAnalysis, () => setFailed(true));
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = `${t.title} isaribi`;
  }, [lang, t]);
  const x = useMemo(() => (analysis && query.trim() ? answer(analysis, query) : null), [analysis, query]);

  const submit = (e) => {
    e.preventDefault();
    setQuery(typed);
    history.replaceState(null, "", `?find&q=${encodeURIComponent(typed)}`);
  };
  const choose = (code) => {
    // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every browser
    document.cookie = localeCookie(code);
    setLang(code);
  };
  const waiting = failed ? t.loadFailed : query.trim() ? t.loading : t.empty;
  return (
    <main className="find">
      <header>
        <form onSubmit={submit}>
          <label htmlFor="package">{t.label}</label>
          <div className="ask">
            <input
              id="package"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={t.placeholder}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit">{t.check}</button>
          </div>
        </form>
        <fieldset>
          <legend>{t.language}</legend>
          {Object.entries(locales).map(([code, l]) => (
            <button key={code} type="button" lang={code} aria-pressed={code === lang} onClick={() => choose(code)}>
              {l.name}
            </button>
          ))}
        </fieldset>
      </header>
      {/* Only the answer is read out, not the lists below it */}
      <p role="status" className="heard">
        {x ? `${query}: ${t.state[summarize(x).state]}` : failed ? t.loadFailed : ""}
      </p>
      <div>
        {x ? (
          <Result x={x} a={analysis} t={t} lang={lang} />
        ) : (
          <section className="answer waiting">
            <h1>{t.title}</h1>
            <p className="advice">{waiting}</p>
            <div className="horizon" aria-hidden="true" />
          </section>
        )}
      </div>
    </main>
  );
}
