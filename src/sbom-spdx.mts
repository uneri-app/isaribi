// SPDX 2.3 (JSON).
import type { License } from "./license.mts";
import type { Part, SbomModel, Tool } from "./sbom-model.mts";

const NONE = "NOASSERTION"; // how SPDX says "unknown"
const SCOPE = {
  prod: "Used in production.",
  dev: "Used for development and tests only.",
  unknown: "Used for production or development: unknown.",
};
const SEVERAL = " The lockfile has this version from more than one source.";

export function toSpdx(m: SbomModel, tool: Tool) {
  // An id may hold only letters, digits, "." and "-", so different refs can end up the same: a number keeps them apart
  const ids = new Map<string, string>();
  const taken = new Set(["SPDXRef-DOCUMENT"]);
  for (const [ref, name] of [[m.root, m.name] as const, ...m.parts.map((p) => [p.ref, label(p)] as const)]) {
    const base = `SPDXRef-${name.replace(/[^A-Za-z0-9.]+/g, "-")}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    ids.set(ref, id);
  }
  const id = (ref: string) => ids.get(ref) as string;
  const custom = new Map<string, string>(); // a license that is not in the SPDX list → the id made for it
  // The ones that a lockfile itself uses keep their name
  for (const { license: l } of m.parts)
    if (l && "expression" in l)
      for (const [ref] of l.expression.matchAll(/LicenseRef-[A-Za-z0-9.-]+/g)) custom.set(ref, ref);
  const licenseId = (l: License | null) => {
    if (!l) return NONE;
    if ("id" in l) return l.id;
    if ("expression" in l) return l.expression;
    if (!custom.has(l.name)) {
      const used = new Set(custom.values());
      let n = custom.size + 1;
      while (used.has(`LicenseRef-isaribi-${n}`)) n++;
      custom.set(l.name, `LicenseRef-isaribi-${n}`);
    }
    return custom.get(l.name) as string;
  };
  const common = { filesAnalyzed: false, supplier: NONE, licenseConcluded: NONE, copyrightText: NONE };
  const packages = [
    {
      SPDXID: id(m.root),
      name: m.name,
      versionInfo: m.version,
      downloadLocation: NONE,
      ...common,
      licenseDeclared: NONE,
      primaryPackagePurpose: "APPLICATION",
      checksums: undefined,
      externalRefs: undefined,
      comment: undefined as string | undefined,
    },
    ...m.parts.map((p) => ({
      SPDXID: id(p.ref),
      name: p.group ? `${p.group}:${p.name}` : p.name,
      versionInfo: p.version,
      downloadLocation: p.url?.replace(/^(git.*)#([0-9a-f]{7,64})$/, "$1@$2") ?? NONE,
      ...common,
      licenseDeclared: licenseId(p.license),
      primaryPackagePurpose: "LIBRARY",
      checksums: p.hash ? [{ algorithm: p.hash.alg.replace("-", ""), checksumValue: p.hash.hex }] : undefined,
      externalRefs: p.purl
        ? [{ referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: p.purl }]
        : undefined,
      comment: p.scope
        ? `${SCOPE[p.scope]}${note(p, "isaribi:severalSources") ? SEVERAL : ""}`
        : `A package of this repository: ${note(p, "isaribi:manifest")}`,
    })),
  ];
  const relate = (spdxElementId: string, relationshipType: string, relatedSpdxElement: string) => ({
    spdxElementId,
    relationshipType,
    relatedSpdxElement,
  });
  return {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: m.version ? `${m.name}-${m.version}` : m.name,
    documentNamespace: `https://spdx.org/spdxdocs/${encodeURIComponent(m.name)}-${m.id}`,
    creationInfo: {
      created: m.created,
      creators: [...(m.author ? [`Organization: ${m.author}`] : []), `Tool: ${tool.name}-${tool.version}`],
      comment: "Made before the build, from the lists of the package managers.",
    },
    comment: [`Coverage: ${m.complete}`, ...m.notes.map((p) => `${p.name}: ${p.value}`)].join("\n"),
    packages,
    hasExtractedLicensingInfos: [...custom].map(([text, licenseId]) => ({
      licenseId,
      name: text,
      extractedText: text,
    })),
    relationships: [
      relate("SPDXRef-DOCUMENT", "DESCRIBES", id(m.root)),
      ...m.own.map((ref) => relate(id(m.root), "CONTAINS", id(ref))),
      ...m.parts.flatMap((p) =>
        p.dependsOn.map((d) =>
          d.dev ? relate(id(d.ref), "DEV_DEPENDENCY_OF", id(p.ref)) : relate(id(p.ref), "DEPENDS_ON", id(d.ref)),
        ),
      ),
    ],
  };
}
const label = (p: Part) => [p.group, p.name, p.version].filter(Boolean).join("-");
const note = (p: Part, name: string) => p.notes.find((x) => x.name === name)?.value ?? "";
