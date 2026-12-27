// CycloneDX 1.7 (JSON).
import type { License } from "./license.mts";
import type { SbomModel, Tool } from "./sbom-model.mts";

const licensesOf = (l: License | null) => (l ? ["expression" in l ? l : { license: l }] : undefined);

export function toCycloneDX(m: SbomModel, tool: Tool) {
  return {
    $schema: "http://cyclonedx.org/schema/bom-1.7.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.7",
    serialNumber: `urn:uuid:${m.id}`,
    version: 1,
    metadata: {
      timestamp: m.created,
      lifecycles: [{ phase: "pre-build" }], // from the lists of the package managers, not from what was built
      tools: { components: [{ type: "application", name: tool.name, version: tool.version }] },
      authors: m.author ? [{ name: m.author }] : undefined,
      component: { type: "application", "bom-ref": m.root, name: m.name, version: m.version },
      properties: m.notes,
    },
    components: m.parts.map((p) => ({
      type: "library",
      "bom-ref": p.ref,
      group: p.group,
      name: p.name,
      version: p.version,
      // A missing scope would mean "required"; isaribi:scope says when it is not known.
      // "excluded" is how CycloneDX calls what is not needed to run the software
      scope: p.scope === "prod" ? "required" : p.scope === "dev" ? "excluded" : undefined,
      hashes: p.hash ? [{ alg: p.hash.alg, content: p.hash.hex }] : undefined,
      licenses: licensesOf(p.license),
      purl: p.purl,
      externalReferences: p.url ? [{ type: "distribution", url: p.url }] : undefined,
      properties: p.notes.length ? p.notes : undefined,
    })),
    dependencies: [
      { ref: m.root, dependsOn: m.own },
      ...m.parts.map((p) => ({ ref: p.ref, dependsOn: p.dependsOn.map((d) => d.ref) })),
    ],
    compositions: [{ aggregate: m.complete, assemblies: [m.root] }],
  };
}
