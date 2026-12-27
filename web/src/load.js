// The analysis of the repository isaribi was started in. src/cli.mts serves it.
const json = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};
export const loadAnalysis = async () => {
  const [repo] = await json("./generic/index.json");
  return json(`./generic/${encodeURIComponent(repo)}.json`);
};
