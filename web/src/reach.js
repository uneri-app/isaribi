// The keys of external packages, for the answer and the screens. Does not depend on React.

// A key is "L<number of the lockfile>::name@version", because every lockfile has a tree of its own. Screens leave out the number
export const bare = (k) => k.replace(/^L\d+::/, "");
export const nameOf = (k) => {
  k = bare(k);
  const i = k.indexOf("@", 1); // a version can have an @ too: git+ssh://git@...
  return i > 0 ? k.slice(0, i) : k;
};
export const verOf = (k) => {
  k = bare(k);
  const i = k.indexOf("@", 1); // a version can have an @ too: git+ssh://git@...
  return i > 0 ? k.slice(i + 1) : "";
};
