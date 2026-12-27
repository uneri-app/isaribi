# Contributing

**Issues are the best way to help**, above all a wrong answer: the package you asked about, what isaribi said, what your package manager says, and the lockfile (or the smallest part of it) that shows it.

**Pull requests are welcome, but are not merged here.** isaribi is developed in another repository, and this one gets one commit for each release. A change that is accepted is applied there, comes out with the next release, and names you as its co-author. Please open an issue before a large change.

## Working on it

Install [mise](https://mise.jdx.dev), then:

```sh
mise install
npm ci && npm ci --prefix web
npm run build # some tests start the server, which needs it
npm test
npm run js:lint && npm run md:lint
```

Two rules shape most decisions:

- What the lockfile lists is there, and what it does not list is not. When there is no list that isaribi can read, the answer is "could not confirm", never "no".
- isaribi sends nothing, and runs no program other than Git. It shows the command of the package manager, and you run it.
