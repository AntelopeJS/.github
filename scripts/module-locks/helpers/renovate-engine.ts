import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readText } from "./read.ts";

export const modules = process.env.RENOVATE_MODULES ?? "";
assert.ok(
  existsSync(join(modules, "renovate", "package.json")),
  "RENOVATE_MODULES names the node_modules folder that holds renovate 44 and json5",
);

/** The options of a renovate 44 config these tests read. Renovate defaults `groupName` and `minimumReleaseAge` to `null`. */
export interface Config {
  schedule?: string[];
  timezone?: string;
  prConcurrentLimit?: number;
  rebaseWhen?: string;
  gitIgnoredAuthors?: string[];
  dependencyDashboard?: { enabled?: boolean };
  dependencyDashboardApproval?: boolean;
  enabled?: boolean;
  automerge?: boolean;
  groupName?: string | null;
  separateMajorMinor?: boolean;
  allowedVersions?: string;
  rangeStrategy?: string;
  minimumReleaseAge?: string | null;
  packageName?: string;
  branchName?: string;
  baseBranch?: string;
  isConflicted?: boolean;
}
export interface CustomManager {
  managerFilePatterns: string[];
  matchStrings: string[];
}
export interface Preset extends Config {
  customManagers: CustomManager[];
}
export interface Upgrade {
  repository: string;
  depType?: string;
  baseBranch?: string;
  manager: string;
  depName: string;
  currentVersion: string;
  currentValue?: string;
  updateType: string;
  packageFile: string;
}

export const url = (path: string): string =>
  pathToFileURL(join(modules, path)).href;

/** Imports a module of the renovate checkout under the exports type `T` declares. */
export async function load<T>(path: string): Promise<T> {
  const imported: unknown = await import(url(path));
  // SAFETY: each call site names the exports of the renovate 44 or json5 module at that path.
  return imported as T;
}

export const { default: JSON5 } = await load<{
  default: { parse: (text: string) => Preset };
}>("json5/lib/index.js");
export const { resolveConfigPresets } = await load<{
  resolveConfigPresets: (config: Config) => Promise<{ config: Config }>;
}>("renovate/dist/config/presets/index.js");
export const { massageConfig } = await load<{
  massageConfig: (config: Config) => Config;
}>("renovate/dist/config/massage.js");
export const { mergeChildConfig } = await load<{
  mergeChildConfig: (parent: Config, child: Config) => Config;
}>("renovate/dist/config/utils.js");
export const { getConfig } = await load<{ getConfig: () => Config }>(
  "renovate/dist/config/defaults.js",
);
export const { applyPackageRules } = await load<{
  applyPackageRules: (config: Config, stage: string) => Promise<Config>;
}>("renovate/dist/util/package-rules/index.js");
export const { getRangeStrategy } = await load<{
  getRangeStrategy: (
    config: Config & { depType: string; currentValue: string },
  ) => string;
}>("renovate/dist/modules/manager/npm/range.js");
export const { api: npm } = await load<{
  api: {
    getNewValue: (config: {
      currentValue: string;
      rangeStrategy: string;
      currentVersion: string;
      newVersion: string;
    }) => string | null;
  };
}>("renovate/dist/modules/versioning/npm/index.js");
export const { generateBranchName } = await load<{
  generateBranchName: (update: Config) => void;
}>("renovate/dist/workers/repository/updates/branch-name.js");
export const { default: platforms } = await load<{
  default: Map<string, object>;
}>("renovate/dist/modules/platform/api.js");
export const { platformScmImpls } = await load<{
  platformScmImpls: Map<string, new () => object>;
}>("renovate/dist/modules/platform/scm.js");
export const { setPlatformApi } = await load<{
  setPlatformApi: (name: string) => void;
}>("renovate/dist/modules/platform/index.js");
export const { getPlatformPrOptions } = await load<{
  getPlatformPrOptions: (config: Config) => { usePlatformAutomerge: boolean };
}>("renovate/dist/workers/repository/update/pr/index.js");
export const { getPrUpdatesTable } = await load<{
  getPrUpdatesTable: (config: Config & { upgrades: Config[] }) => string;
}>("renovate/dist/workers/repository/update/pr/body/updates-table.js");
export const { checkAutoMerge } = await load<{
  checkAutoMerge: (
    pr: { number: number; title: string },
    config: Config,
  ) => Promise<{ automerged: boolean }>;
}>("renovate/dist/workers/repository/update/pr/automerge.js");

export const preset = JSON5.parse(
  readText(new URL("../../../renovate.json5", import.meta.url)),
);
export const config: Config = massageConfig(
  mergeChildConfig(getConfig(), (await resolveConfigPresets(preset)).config),
);

export async function lookup(
  upgrade: Upgrade & { datasource: string },
): Promise<string | undefined> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  return result.packageName;
}

export async function rules(upgrade: Upgrade): Promise<{
  enabled: boolean;
  groupName?: string;
  automerge: boolean;
  minimumReleaseAge?: string;
}> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  return {
    enabled: result.enabled !== false,
    groupName: result.groupName ?? undefined,
    automerge: result.automerge === true,
    minimumReleaseAge: result.minimumReleaseAge ?? undefined,
  };
}

export const testStack = {
  repository: "AntelopeJS/dms-mailing",
  manager: "custom.regex",
  depName: "@antelopejs/dms",
  currentVersion: "1.2.0",
  packageFile: "packages/dms-mailing/src/test/antelope-modules.ts",
};
export async function branch(upgrade: Upgrade): Promise<string | undefined> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  generateBranchName(result);
  return result.branchName;
}
