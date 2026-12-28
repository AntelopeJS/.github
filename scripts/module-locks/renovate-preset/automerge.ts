import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getPlatformPrOptions,
  rules,
  testStack,
} from "../helpers/renovate-engine.ts";
import { branchOf, renovateMerges } from "../helpers/renovate-github.ts";

async function automerges(
  repository: string,
  baseBranch: string,
): Promise<boolean[]> {
  const vue = {
    repository,
    baseBranch,
    manager: "npm",
    depName: "vue",
    currentVersion: "3.4.0",
    packageFile: "package.json",
  };
  return [
    (
      await rules({
        ...testStack,
        repository,
        baseBranch,
        updateType: "patch",
        packageFile: "antelope.config.ts",
      })
    ).automerge,
    (await rules({ ...vue, updateType: "minor" })).automerge,
    (await rules({ ...vue, updateType: "major" })).automerge,
  ];
}

test("a person merges in k8s-gitops-infra, antelope-hardening and antelope-compliance, and in cloud outside develop", async () => {
  for (const repository of [
    "AntelopeJS/k8s-gitops-infra",
    "AntelopeJS/antelope-hardening",
    "AntelopeJS/antelope-compliance",
  ]) {
    for (const baseBranch of ["main", "develop"])
      assert.deepEqual(
        await automerges(repository, baseBranch),
        [false, false, false],
        `${repository} ${baseBranch}`,
      );
  }
  assert.deepEqual(await automerges("AntelopeJS/cloud", "main"), [
    false,
    false,
    false,
  ]);
});

test("in the Altab-S-R-L repositories the AntelopeJS packages merge on green and a person merges every third-party update", async () => {
  for (const baseBranch of ["main", "develop"])
    assert.deepEqual(
      await automerges("Altab-S-R-L/omnitec-dashboard", baseBranch),
      [true, false, false],
      baseBranch,
    );
  const action = {
    repository: "Altab-S-R-L/omnitec-dashboard",
    manager: "github-actions",
    depName: "actions/checkout",
    currentVersion: "v7.0.1",
    updateType: "minor",
    packageFile: ".github/workflows/deploy.yml",
  };
  assert.equal((await rules(action)).automerge, false);
});

test("an AntelopeJS packages update of an Altab-S-R-L repository merges through GitHub's auto-merge and the merge queue, never through Renovate's own check", async () => {
  assert.equal(
    getPlatformPrOptions(await branchOf("Altab-S-R-L/omnitec-dashboard"))
      .usePlatformAutomerge,
    true,
  );
  assert.equal(await renovateMerges("Altab-S-R-L/omnitec-dashboard"), false);
});

test("Renovate proposes no change to a workflow antelopejs-sync writes, whose action pins move in tooling-configs, and still updates a hand-written one", async () => {
  const setupNode = {
    repository: "AntelopeJS/dms-mailing",
    manager: "github-actions",
    depName: "actions/setup-node",
    currentVersion: "v7.1.0",
  };
  for (const packageFile of [
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
    ".github/workflows/next-sync.yml",
  ]) {
    for (const updateType of ["minor", "major", "digest", "pinDigest"])
      assert.equal(
        (await rules({ ...setupNode, updateType, packageFile })).enabled,
        false,
        `${packageFile} ${updateType}`,
      );
  }
  assert.equal(
    (
      await rules({
        ...setupNode,
        updateType: "minor",
        packageFile: ".github/workflows/deploy.yml",
      })
    ).enabled,
    true,
  );
  assert.equal(
    (
      await rules({
        ...setupNode,
        repository: "AntelopeJS/.github",
        updateType: "minor",
        packageFile: ".github/workflows/next-sync.yml",
      })
    ).enabled,
    true,
    "the shared next-sync.yml of AntelopeJS/.github",
  );
});

test("cloud's updates into develop merge on green", async () => {
  assert.deepEqual(await automerges("AntelopeJS/cloud", "develop"), [
    true,
    true,
    true,
  ]);
});
