// Every file in locales/ is a language. Vite collects them when it builds; adding a file is enough.
const files = import.meta.glob("./locales/*.js", { eager: true });
export const locales = Object.fromEntries(
  Object.entries(files)
    .map(([path, l]) => [path.match(/([\w-]+)\.js$/)[1], l])
    .sort(([x], [y]) => (y === "en") - (x === "en") || x.localeCompare(y)),
);
