import {
  dependencyFields,
  type DependencyField,
  type Manifest,
  type PackageSource,
} from "./plan-types.ts";
import { isPreviewSpec } from "./version.ts";

export interface Dependency {
  field: DependencyField;
  name: string;
  spec: string;
}

export function dependenciesOf(manifest: Manifest): Dependency[] {
  return dependencyFields.flatMap((field) =>
    Object.entries(manifest[field] ?? {}).map(([name, spec]) => ({
      field,
      name,
      spec,
    })),
  );
}

export function edgesOf(
  source: PackageSource,
  targets: ReadonlySet<string>,
  runtimeOnly: boolean,
): string[] {
  const manifestEdges = dependenciesOf(source.manifest)
    .filter(
      ({ field, spec }) =>
        field !== "devDependencies" || (!runtimeOnly && isPreviewSpec(spec)),
    )
    .map(({ name }) => name);
  const configEdges = runtimeOnly
    ? []
    : source.configPins.map(({ name }) => name);
  return [...manifestEdges, ...configEdges].filter(
    (name) => targets.has(name) && name !== source.manifest.name,
  );
}

/** Where Tarjan's walk first reached a package, and the lowest index reachable from it. */
export interface Visit {
  index: number;
  low: number;
}

export function components(
  sources: readonly PackageSource[],
  targets: ReadonlySet<string>,
  runtimeOnly: boolean,
): PackageSource[][] {
  const members = new Set(sources.map((source) => source.manifest.name));
  const edges = new Map(
    sources.map((source) => [
      source.manifest.name,
      edgesOf(source, targets, runtimeOnly).filter((name) => members.has(name)),
    ]),
  );
  const visited = new Map<string, Visit>();
  const stack: string[] = [];
  const result: PackageSource[][] = [];

  const visit = (name: string): Visit => {
    const node = { index: visited.size, low: visited.size };
    visited.set(name, node);
    stack.push(name);
    for (const next of edges.get(name) ?? []) {
      const seen = visited.get(next);
      if (seen === undefined) node.low = Math.min(node.low, visit(next).low);
      else if (stack.includes(next)) node.low = Math.min(node.low, seen.index);
    }
    if (node.low === node.index) {
      const members = new Set(stack.splice(stack.lastIndexOf(name)));
      result.push(
        sources.filter((source) => members.has(source.manifest.name)),
      );
    }
    return node;
  };

  for (const source of sources) {
    if (!visited.has(source.manifest.name)) visit(source.manifest.name);
  }
  return result;
}

export function releaseOrder(
  sources: readonly PackageSource[],
  exclude: ReadonlySet<string>,
): PackageSource[][] {
  const targets = new Set(
    sources
      .map((source) => source.manifest.name)
      .filter((name) => !exclude.has(name)),
  );
  return components(sources, targets, false).flatMap((component) =>
    component.length === 1 ? [component] : components(component, targets, true),
  );
}
