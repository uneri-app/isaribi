# isaribi

A package is in the news, and someone asks: "Are we using it? In production, or only for development?"

I could not answer on the spot. It was my own repository, but every language had its own command, and I could not tell what I had missed.

So I made isaribi. Type the name once, and show them the screen.

isaribi answers from the manifests and lockfiles that are already in your repository: whether the package is there, in which version, for production or only for development, and what brought it in. It also writes one SBOM, in CycloneDX or SPDX. It runs on your computer and sends nothing.

It supports npm, Cargo and Maven. With Maven, it often cannot tell the version, and it cannot confirm indirect dependencies.

This is an early version. The commands and their output may still change.

## Use it

You need [Node.js](https://nodejs.org) 20 or later. Run it inside your repository:

```sh
npx @uneri-app/isaribi                      # open the answer in the browser
npx @uneri-app/isaribi find axios           # answer in the terminal
npx @uneri-app/isaribi find axios@1.14.1    # ask about one version
```

To type `isaribi` alone, as in the examples below, install it with `npm install -g @uneri-app/isaribi`. `isaribi --help` lists the options.

## Supported package managers

isaribi reads the list your package manager wrote. A package on the list is in the repository; a package that is not on it is not. When there is no list to read, isaribi says it could not confirm, and shows the command that would make one. It never runs that command.

| Language               | Package manager | What isaribi reads                  | Indirect dependencies     | Production or development                                                                                    | Checked against                                             |
| ---------------------- | --------------- | ----------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| JavaScript, TypeScript | npm             | `package-lock.json`, `package.json` | Yes                       | Yes; when one version is installed in two places with different dependencies, those may be called production | `npm ls`, on 129 lockfiles                                  |
| Rust                   | Cargo           | `Cargo.lock`, `Cargo.toml`          | Yes                       | Yes; crates behind disabled features may be called production                                                | `cargo tree`, on 3 public repositories                      |
| Java                   | Maven           | `pom.xml`                           | No; Maven has no lockfile | Only when the repository's own `pom.xml` files decide the scope                                              | `mvn dependency:tree`, on 34 projects, most of them Quarkus |

Without a lockfile, isaribi answers only for the packages that are declared. For any other package it says it could not confirm. With Maven this is always so: run `mvn dependency:tree` for the indirect dependencies.

### Not supported yet

isaribi does not read these. When a repository has one, isaribi says so instead of answering that a package is not there, and still answers for the parts it supports. The SBOM names what is missing from it.

- JavaScript: pnpm (`pnpm-lock.yaml`), Yarn (`yarn.lock`), Bun (`bun.lock`), Deno (`deno.lock`), `npm-shrinkwrap.json`. isaribi still answers for the packages that are declared, without their exact version
- Go (`go.mod`), Gradle (`build.gradle`, `build.gradle.kts`, `gradle.lockfile`)
- Python: uv (`uv.lock`), Poetry (`poetry.lock`), pip (`requirements.txt`), `pyproject.toml`, `setup.py`, Pipenv (`Pipfile.lock`), PDM (`pdm.lock`), `pylock.toml`, Conda (`environment.yml`), Pixi (`pixi.lock`)
- Ruby (`Gemfile.lock`), PHP (`composer.lock`), .NET (`*.csproj`, `packages.lock.json`)
- Swift (`Package.resolved`), CocoaPods (`Podfile.lock`), Dart (`pubspec.lock`), Elixir (`mix.lock`)
- Scala (`build.sbt`), Clojure (`deps.edn`), Haskell (`stack.yaml.lock`), C and C++ (`conanfile.txt`, `vcpkg.json`)

## Stop a build in CI

```sh
isaribi find npm:axios@1.14.1 --fail-on-prod
```

| The answer                                          | `--fail-on-prod` | `--fail-on-any` |
| --------------------------------------------------- | ---------------- | --------------- |
| Used in production                                  | 1                | 1               |
| There, but not known whether for production         | 3                | 1               |
| Only for development and tests, or only in examples | 0                | 1               |
| Could not confirm                                   | 3                | 3               |
| Not there                                           | 0                | 0               |

These are the exit codes. Any code but 0 stops a CI job, so what could not be confirmed never passes as "not there". When a list of the product could not be read, `--fail-on-prod` ends with 3 even if the package is only found for development: production may use it there. A question that isaribi cannot answer, such as a version range, ends with 2. Without these options, `find` ends with 0 whatever it finds.

`npm:`, `cargo:` or `maven:` in front of the name asks about that ecosystem only. A crate with the same name does not stop the build then, and neither does a list of another ecosystem that isaribi cannot read. In a repository that also has a `pom.xml`, use it for npm and Cargo packages: Maven has no lockfile, so without it the answer for a package that is not there is "could not confirm".

Replace `<version>` with the version you use.

```yaml
name: Banned packages
on: [pull_request]
permissions:
  contents: read
jobs:
  isaribi:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: npx --yes @uneri-app/isaribi@<version> find npm:axios@1.14.1 --fail-on-any
```

## SBOM

```sh
isaribi sbom --ref v1.2.0 --author "Example Inc." -o sbom.cdx.json
isaribi sbom --ref v1.2.0 --author "Example Inc." --format spdx -o sbom.spdx.json
```

`--ref` takes a tag, a branch or a commit, and reads the repository as it was then, without checking it out. Without it, isaribi reads the files on disk, and the SBOM says so. `find` and the browser take `--ref` too. In the browser, both formats can be saved from below the answer.

| In the SBOM                           | Where it comes from                                                                                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Format                                | CycloneDX 1.7 or SPDX 2.3, both JSON, with the same packages                                                                                                                                 |
| Name, version, package URL, relations | The lockfile, or `pom.xml`                                                                                                                                                                   |
| Production or development             | The same answer as `isaribi find`                                                                                                                                                            |
| License                               | `package-lock.json`. `Cargo.lock` and `pom.xml` do not have the licenses of dependencies                                                                                                     |
| Hash                                  | `package-lock.json` and `Cargo.lock`                                                                                                                                                         |
| Download address                      | `package-lock.json`, without user names, passwords and query strings                                                                                                                         |
| Tag, commit, time, tool               | Git and isaribi. A tag can be moved, so check the commit                                                                                                                                     |
| Author                                | `--author`. isaribi does not guess it                                                                                                                                                        |
| What is missing                       | Files that could not be read, and dependencies that are declared but not in the lockfile, each with the reason. The SBOM is then marked as incomplete (SPDX: in the comment on the document) |

When a lockfile has one version from more than one source, such as a registry and a fork on Git, the SBOM says so and gives neither a hash nor an address.

What is not known is written as `unknown` (CycloneDX) or `NOASSERTION` (SPDX), such as who makes a package. isaribi does not look it up, because it sends nothing. The SBOM is made from the lists of the package managers, before the build: it does not cover what a build or a container image adds.

The same tag and the same version of isaribi give the same SBOM, except for its time and its id.

### Attach it to a GitHub release

Replace `<version>` with the version you use.

```yaml
name: SBOM
on:
  push:
    tags: ["v*"]
permissions:
  contents: write # to attach files to the release
jobs:
  sbom:
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: ${{ github.token }}
      TAG: ${{ github.ref_name }}
    steps:
      - uses: actions/checkout@v7
      - run: |
          npx --yes @uneri-app/isaribi@<version> sbom --ref "$TAG" --author "Example Inc." -o sbom.cdx.json
          npx --yes @uneri-app/isaribi@<version> sbom --ref "$TAG" --author "Example Inc." --format spdx -o sbom.spdx.json
      - run: |
          gh release view "$TAG" || gh release create "$TAG" --verify-tag --generate-notes
          gh release upload "$TAG" sbom.cdx.json sbom.spdx.json --clobber
```

## License

[Apache-2.0](LICENSE). The package on npm also contains other packages, listed with their licenses in its `THIRD-PARTY-LICENSES.txt`.

## The name

isaribi ("fishing fire" in Japanese) is named after the lights that squid boats carry at night off Yobuko, Japan. On a dark sea, a light tells you a boat is there. isaribi does the same for a package in your repository.
