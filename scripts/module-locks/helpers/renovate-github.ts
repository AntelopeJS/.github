import {
  applyPackageRules,
  checkAutoMerge,
  config,
  generateBranchName,
  platformScmImpls,
  platforms,
  setPlatformApi,
  type Config,
} from "./renovate-engine.ts";
/** The GitHub a Renovate run sees: a base branch with or without a merge queue, and a green pull request Renovate's own check may merge or queue. */
export const github = {
  mergeQueue: true,
  inQueue: false,
  merge: (): void => undefined,
};
platforms.set("stub", {
  isBranchMergeQueueEnabled: () => Promise.resolve(github.mergeQueue),
  isPrInMergeQueue: () => Promise.resolve(github.inQueue),
  getBranchStatus: () => Promise.resolve("green"),
  mergePr: () => {
    github.merge();
    return Promise.resolve(true);
  },
});
platformScmImpls.set(
  "stub",
  class {
    isBranchModified(): Promise<boolean> {
      return Promise.resolve(false);
    }
  },
);
setPlatformApi("stub");

/** The config of the AntelopeJS packages branch of `repository`, as Renovate's own automerge check reads it. */
export async function branchOf(repository: string): Promise<Config> {
  const upgrade = {
    repository,
    baseBranch: "main",
    manager: "npm",
    depName: "@antelopejs/interface-core",
    currentVersion: "1.2.0",
    updateType: "minor",
    packageFile: "package.json",
  };
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  generateBranchName(result);
  return { ...result, isConflicted: false };
}

/** Whether a Renovate run's own automerge check merges a green pull request of `repository` into a base without a merge queue. */
export async function renovateMerges(repository: string): Promise<boolean> {
  let merged = false;
  Object.assign(github, {
    mergeQueue: false,
    inQueue: false,
    merge: () => (merged = true),
  });
  await checkAutoMerge(
    { number: 1, title: "Update AntelopeJS packages" },
    await branchOf(repository),
  );
  return merged;
}
