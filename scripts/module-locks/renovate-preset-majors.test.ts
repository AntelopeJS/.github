import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyPackageRules,
  branch,
  config,
  rules,
  testStack,
} from "./helpers/renovate-engine.ts";

test("a third-party major keeps its own pull request, so a breaking one holds back no patch", async () => {
  assert.equal(
    (
      await rules({
        repository: "AntelopeJS/brevo-private",
        manager: "npm",
        depName: "rimraf",
        currentVersion: "6.1.3",
        updateType: "major",
        packageFile: "package.json",
      })
    ).groupName,
    undefined,
  );
});

test("a tooling configs major arrives with the other AntelopeJS packages and the linter majors it pins", async () => {
  const npm = {
    repository: "AntelopeJS/interface-core",
    manager: "npm",
    currentVersion: "1.0.0",
    updateType: "major",
    packageFile: "package.json",
  };
  for (const [depName, repository] of [
    ["@antelopejs/tooling-configs", npm.repository],
    ["@oxlint/plugins", npm.repository],
    ["oxfmt", "AntelopeJS/tooling-configs"],
    ["oxlint", "AntelopeJS/tooling-configs"],
  ] as const) {
    const update = { ...npm, repository, depName };
    assert.notEqual((await rules(update)).enabled, false, depName);
    assert.equal(await branch(update), "renovate/antelopejs-packages", depName);
  }
  assert.equal(
    await branch({
      ...npm,
      manager: "github-actions",
      depName: "AntelopeJS/tooling-configs",
      packageFile: ".github/workflows/deploy.yml",
    }),
    "renovate/antelopejs-packages",
  );
});

test("oxfmt and oxlint get no pull request of their own in a consumer, and tooling-configs keeps receiving them", async () => {
  for (const depName of ["oxfmt", "oxlint"])
    for (const [repository, enabled] of [
      ["AntelopeJS/interface-core", false],
      ["AntelopeJS/tooling-configs", true],
    ] as const)
      assert.equal(
        (
          await rules({
            manager: "npm",
            currentVersion: "1.0.0",
            updateType: "minor",
            packageFile: "package.json",
            repository,
            depName,
          })
        ).enabled,
        enabled,
        `${repository} ${depName}`,
      );
});

test("every update type merges on its own, majors and third-party 0.x minors included", async () => {
  const action = {
    repository: "AntelopeJS/dms-media",
    manager: "github-actions",
    depName: "pnpm/action-setup",
    packageFile: ".github/workflows/deploy.yml",
  };
  const vue = {
    repository: "AntelopeJS/dms-media",
    manager: "npm",
    depName: "vue",
    packageFile: "package.json",
  };
  assert.equal(
    (await rules({ ...testStack, updateType: "major" })).automerge,
    true,
  );
  assert.equal(
    (await rules({ ...vue, currentVersion: "3.4.0", updateType: "major" }))
      .automerge,
    true,
  );
  assert.equal(
    (
      await rules({
        ...action,
        depName: "actions/checkout",
        currentVersion: "v4",
        updateType: "major",
      })
    ).automerge,
    true,
  );
  for (const currentVersion of ["0.4.0", "0.0.3", "1.0.0", "10.2.0"]) {
    assert.equal(
      (await rules({ ...vue, currentVersion, updateType: "minor" })).automerge,
      true,
      currentVersion,
    );
    assert.equal(
      (await rules({ ...vue, currentVersion, updateType: "patch" })).automerge,
      true,
      currentVersion,
    );
  }
  assert.equal(
    (await rules({ ...action, currentVersion: "v0.4.0", updateType: "minor" }))
      .automerge,
    true,
  );
});

test("an @types/node below 24 moves to 24 and one from 24 on keeps its major, each in that package's own range", async () => {
  const types = {
    repository: "AntelopeJS/api",
    manager: "npm",
    depName: "@types/node",
    packageName: "@types/node",
    updateType: "major",
    packageFile: "playground/package.json",
  };
  for (const currentVersion of ["20.17.30", "22.19.1", "23.11.0"]) {
    const dep = { ...types, currentVersion };
    const older = await applyPackageRules({ ...config, ...dep }, "pre-lookup");
    assert.equal(older.enabled, true, currentVersion);
    assert.equal(older.allowedVersions, "<25", currentVersion);
    assert.equal(older.separateMajorMinor, false, currentVersion);
    assert.equal(older.rangeStrategy, "bump", currentVersion);
  }
  for (const currentVersion of ["24.0.0", "26.6.12"]) {
    const dep = { ...types, currentVersion };
    const current = await applyPackageRules(
      { ...config, ...dep },
      "pre-lookup",
    );
    assert.equal(current.enabled, false, currentVersion);
    assert.equal(current.allowedVersions, undefined, currentVersion);
  }
});

test("a 0.x minor of an AntelopeJS package or of the tooling configs merges on its own", async () => {
  assert.equal(
    (
      await rules({
        ...testStack,
        currentVersion: "0.4.0",
        updateType: "minor",
      })
    ).automerge,
    true,
  );
  const npm = {
    repository: "AntelopeJS/interface-core",
    manager: "npm",
    currentVersion: "0.10.6",
    updateType: "minor",
    packageFile: "package.json",
  };
  assert.deepEqual(
    await rules({ ...npm, depName: "@antelopejs/interface-dms" }),
    {
      enabled: true,
      groupName: "AntelopeJS packages",
      automerge: true,
      minimumReleaseAge: undefined,
    },
  );
  for (const depName of [
    "@antelopejs/tooling-configs",
    "oxfmt",
    "oxlint",
    "@oxlint/plugins",
  ]) {
    assert.equal(
      (await rules({ ...npm, depName })).groupName,
      "AntelopeJS packages",
      depName,
    );
    assert.equal((await rules({ ...npm, depName })).automerge, true, depName);
  }
  const docsAction = {
    repository: "AntelopeJS/interface-core",
    manager: "github-actions",
    depName: "AntelopeJS/tooling-configs",
    currentVersion: "v0.10.6",
    updateType: "minor",
    packageFile: ".github/workflows/deploy.yml",
  };
  assert.deepEqual(await rules(docsAction), {
    enabled: true,
    groupName: "AntelopeJS packages",
    automerge: true,
    minimumReleaseAge: undefined,
  });
});
