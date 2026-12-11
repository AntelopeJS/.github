import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { syncRepository } from "./helpers/sync.ts";
import { git, root, runStep, write } from "./helpers/workflow.ts";
import {
  APPLY,
  CREDENTIALS,
  renovateBranch,
  renovateSync,
} from "./helpers/renovate-sync.ts";

let patches = 0;
const pushCheckout = (synced: Record<string, string>) => {
  const dir = syncRepository(undefined, "AGENTS.md");
  renovateBranch(dir, { "pnpm-lock.yaml": "core: 1.24.8\n" });
  write(dir, synced);
  git(dir, "add", "-A");
  patches += 1;
  const patch = join(root, `push-${patches}.patch`);
  writeFileSync(patch, `${git(dir, "diff", "--cached", "--binary")}\n`);
  git(dir, "reset", "-q", "--hard");
  return { dir, patch };
};

const RENOVATE = { HEAD_REF: "renovate/antelopejs-tooling-configs-0.x" };
describe("ci-renovate-sync.yml push job", () => {
  test("applies an action change, which the app token pushes without a workflows permission", () => {
    const { dir, patch } = pushCheckout({
      ".github/actions/setup/action.yml": "name: x\n",
    });

    const apply = runStep(renovateSync, APPLY, dir, {
      ...RENOVATE,
      PATCH: patch,
    });

    assert.equal(apply.status, 0, apply.stdout);
    assert.equal(
      git(dir, "diff", "--cached", "--name-only"),
      ".github/actions/setup/action.yml",
    );
    assert.equal(apply.outputs.workflows, undefined);
  });

  test("applies the workflows antelopejs-sync writes on a Renovate branch, and asks the app token for workflows: write", () => {
    const owned = [
      ".github/workflows/ci.yml",
      ".github/workflows/next-sync.yml",
      ".github/workflows/release.yml",
    ];
    const { dir, patch } = pushCheckout({
      "AGENTS.md": "synced\n",
      ...Object.fromEntries(
        owned.map((path): [string, string] => [path, "name: x\n"]),
      ),
    });

    const apply = runStep(renovateSync, APPLY, dir, {
      ...RENOVATE,
      PATCH: patch,
    });

    assert.equal(apply.status, 0, apply.stdout);
    assert.deepEqual(
      git(dir, "diff", "--cached", "--name-only").split("\n"),
      [...owned, "AGENTS.md"].sort(),
    );
    assert.equal(apply.outputs.workflows, "write");
  });

  test("refuses a patch that touches a workflow antelopejs-sync does not write, so it is not pushed", () => {
    for (const path of [
      ".github/workflows/deploy.yml",
      ".GitHub/Workflows/ci.yml",
      ".github/workflows/ci.yaml",
      ".github/workflows/é.yml",
      '.github/workflows/a"b.yml',
    ]) {
      const { dir, patch } = pushCheckout({
        "AGENTS.md": "synced\n",
        ".github/workflows/ci.yml": "name: x\n",
        [path]: "name: x\n",
      });
      const summary = join(root, "summary.md");
      writeFileSync(summary, "");

      const apply = runStep(renovateSync, APPLY, dir, {
        ...RENOVATE,
        PATCH: patch,
        GITHUB_STEP_SUMMARY: summary,
      });

      assert.notEqual(apply.status, 0, path);
      assert.match(
        apply.stdout,
        /::error::The sync output changes a workflow file antelopejs-sync does not write; nothing pushed\./,
      );
      assert.ok(readText(summary).includes(`- ${path}`));
      assert.ok(
        !readText(summary).includes("- .github/workflows/ci.yml\n"),
        path,
      );
      assert.equal(apply.outputs.workflows, undefined);
    }
  });
});

describe("ci-renovate-sync.yml push job refusals", () => {
  test("refuses a workflow antelopejs-sync writes when the branch is not a Renovate branch", () => {
    for (const branch of ["fix/ci", "main", "x-renovate/ci"]) {
      const { dir, patch } = pushCheckout({
        ".github/workflows/ci.yml": "name: x\n",
      });
      const summary = join(root, "summary.md");
      writeFileSync(summary, "");

      const apply = runStep(renovateSync, APPLY, dir, {
        HEAD_REF: branch,
        PATCH: patch,
        GITHUB_STEP_SUMMARY: summary,
      });

      assert.notEqual(apply.status, 0, branch);
      assert.ok(
        readText(summary).includes("- .github/workflows/ci.yml"),
        branch,
      );
      assert.equal(apply.outputs.workflows, undefined);
    }
  });

  test("refuses a patch that renames a workflow away", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, { ".github/workflows/old.yml": "name: old\n" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "workflow");
    git(dir, "mv", ".github/workflows/old.yml", "docs.yml");
    const patch = join(root, "rename.patch");
    writeFileSync(patch, `${git(dir, "diff", "--cached", "--binary")}\n`);
    git(dir, "reset", "-q", "--hard");

    const apply = runStep(renovateSync, APPLY, dir, {
      ...RENOVATE,
      PATCH: patch,
      GITHUB_STEP_SUMMARY: join(root, "summary.md"),
    });

    assert.notEqual(apply.status, 0);
  });

  test("applies a sync output outside workflow paths", () => {
    const { dir, patch } = pushCheckout({ "AGENTS.md": "synced\n" });

    const apply = runStep(renovateSync, APPLY, dir, {
      ...RENOVATE,
      PATCH: patch,
    });

    assert.equal(apply.status, 0, apply.stdout);
    assert.equal(git(dir, "diff", "--cached", "--name-only"), "AGENTS.md");
  });

  test("pushes nothing and names the secrets unless both release app secrets are forwarded", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    const secrets = (id: string, key: string) =>
      runStep(renovateSync, CREDENTIALS, dir, {
        RELEASE_APP_ID: id,
        RELEASE_APP_PRIVATE_KEY: key,
      });

    assert.equal(secrets("1", "key").status, 0);
    for (const [id, key] of [
      ["", ""],
      ["1", ""],
      ["", "key"],
    ]) {
      const missing = secrets(id, key);

      assert.notEqual(
        missing.status,
        0,
        `RELEASE_APP_ID=${id} RELEASE_APP_PRIVATE_KEY=${key}`,
      );
      assert.match(
        missing.stdout,
        /::error::The sync output was not pushed: the job that calls ci-renovate-sync\.yml must forward RELEASE_APP_ID and RELEASE_APP_PRIVATE_KEY\./,
      );
    }
  });
});
