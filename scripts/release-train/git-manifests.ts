import type { Checkout, Place, Revision } from "./git-checkout.ts";
import { posix } from "node:path";
import { requirementFields, type Requirement } from "./floors.ts";
import {
  dependencyFields,
  type ConfigPin,
  type Manifest,
} from "./plan-types.ts";
import { isPreviewSpec, parseVersion } from "./version.ts";
import {
  isJsonObject,
  isString,
  parseJson,
  readJson,
  type Json,
} from "./json.ts";
import { exec, type System } from "./system.ts";

export const configBlockPattern = /\{[^{}]*\}/g;
export const sourcePackagePattern =
  /["']?\bpackage["']?\s*:\s*(["'`])([^"'`]+)\1/;
export const sourceVersionPattern =
  /["']?\bversion["']?\s*:\s*(["'`])([^"'`]+)\1/;
export function parseManifest(text: string, where: string): Manifest {
  const value = readJson(text);
  if (
    !isJsonObject(value) ||
    !isString(value.name) ||
    !isString(value.version)
  ) {
    throw new Error(`${where} has no name or version.`);
  }
  if (parseVersion(value.version) === null)
    throw new Error(`${where} has an invalid version ${value.version}.`);
  const manifest: Manifest = { name: value.name, version: value.version };
  if (isJsonObject(value.engines) && isString(value.engines.node))
    manifest.engines = { node: value.engines.node };
  for (const field of dependencyFields) {
    const specs = value[field];
    if (specs === undefined) continue;
    if (!isJsonObject(specs) || !Object.values(specs).every(isString)) {
      throw new Error(`${where} has an invalid ${field} field.`);
    }
    manifest[field] = Object.fromEntries(
      Object.entries(specs).flatMap(([name, spec]) =>
        isString(spec) ? [[name, spec]] : [],
      ),
    );
  }
  return manifest;
}

export function readManifest(
  system: System,
  repository: string,
  revision: string,
  directory: string,
  where: string,
): Manifest | null {
  const file = posix.join(directory, "package.json");
  const listed = exec(system, "git", [
    "-C",
    repository,
    "ls-tree",
    "--name-only",
    revision,
    "--",
    file,
  ]).trim();
  return listed === ""
    ? null
    : parseManifest(
        exec(system, "git", ["-C", repository, "show", `${revision}:${file}`]),
        where,
      );
}

/**
 * The directories under a workspace root that hold a released package, a `package.json` beside a `.release-it.json`.
 * Null when the directory's own `package.json` names a package, or when no released package is under it. A
 * private `package.json` with a name and a version and no `.release-it.json` beside it is a workspace root, not a package.
 */
export function workspacePackages(
  system: System,
  { repository }: Checkout,
  { name: revision }: Revision,
  directory: string,
): string[] | null {
  const value = readJson(
    exec(system, "git", [
      "-C",
      repository,
      "show",
      `${revision}:${posix.join(directory, "package.json")}`,
    ]),
  );
  const named =
    isJsonObject(value) && isString(value.name) && isString(value.version)
      ? value
      : null;
  if (named !== null && named.private !== true) return null;
  const files = exec(system, "git", [
    "-C",
    repository,
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    revision,
    "--",
    directory,
  ]).split("\0");
  const tracked = new Set(files);
  if (named !== null && tracked.has(posix.join(directory, ".release-it.json")))
    return null;
  const released = files
    .filter((file) => posix.basename(file) === ".release-it.json")
    .map((file) => posix.dirname(file))
    .filter(
      (inner) =>
        inner !== directory && tracked.has(posix.join(inner, "package.json")),
    );
  return released.length === 0 ? null : released.sort();
}

export function packedVersion(
  system: System,
  repository: string,
  revision: string,
  directory: string,
): [string, string][] {
  const file = posix.join(directory, "package.json");
  if (
    exec(system, "git", [
      "-C",
      repository,
      "ls-tree",
      "--name-only",
      revision,
      "--",
      file,
    ]).trim() === ""
  )
    return [];
  let value: Json;
  try {
    value = readJson(
      exec(system, "git", ["-C", repository, "show", `${revision}:${file}`]),
    );
  } catch {
    return [];
  }
  if (
    !isJsonObject(value) ||
    !isString(value.name) ||
    !isString(value.version) ||
    parseVersion(value.version) === null
  )
    return [];
  return [[value.name, value.version]];
}

export function requirementsOf(
  text: string,
  file: string,
  own: string,
): Requirement[] {
  const value = parseJson(text);
  if (!isJsonObject(value)) return [];
  return requirementFields.flatMap((field) => {
    const specs = value[field];
    if (!isJsonObject(specs)) return [];
    return Object.entries(specs).flatMap(([name, spec]) =>
      isString(spec) && name.startsWith("@antelopejs/") && name !== own
        ? [{ file, field, name, spec }]
        : [],
    );
  });
}

/** Each tracked file of a name under the directory at a revision, less those of the `nested` directories, with its text. */
export function trackedFiles(
  system: System,
  repository: string,
  revision: string,
  { directory, nested }: Place,
  name: string,
): { file: string; text: string }[] {
  return exec(system, "git", [
    "-C",
    repository,
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    revision,
    "--",
    directory,
  ])
    .split("\0")
    .filter(
      (file) =>
        posix.basename(file) === name &&
        !nested.some((inner) => file.startsWith(`${inner}/`)),
    )
    .map((file) => ({
      file: posix.relative(directory, file),
      text: exec(system, "git", [
        "-C",
        repository,
        "show",
        `${revision}:${file}`,
      ]),
    }));
}

/** The requirements every tracked `package.json` under the directory declares at a revision. None without a revision. */
export function readRequirements(
  system: System,
  repository: string,
  revision: string | null,
  place: Place,
  own: string,
): Requirement[] {
  if (revision === null) return [];
  return trackedFiles(
    system,
    repository,
    revision,
    place,
    "package.json",
  ).flatMap(({ file, text }) => requirementsOf(text, file, own));
}

/**
 * The previews the module sources of every tracked `antelope.config.ts` and `antelope.test.ts` under the directory load
 * at a revision: each innermost `{ ... }` that names a `package` and a preview `version`, as the stable run's "Apply
 * dependency ranges" step reads them.
 */
export function readConfigPins(
  system: System,
  repository: string,
  revision: string,
  place: Place,
): ConfigPin[] {
  return ["antelope.config.ts", "antelope.test.ts"]
    .flatMap((name) => trackedFiles(system, repository, revision, place, name))
    .flatMap(({ file, text }) =>
      [...text.matchAll(configBlockPattern)].flatMap(([block]) => {
        const name = sourcePackagePattern.exec(block)?.[2];
        const spec = sourceVersionPattern.exec(block)?.[2];
        return name === undefined || spec === undefined || !isPreviewSpec(spec)
          ? []
          : [{ file, name, spec }];
      }),
    );
}
