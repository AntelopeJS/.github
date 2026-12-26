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

describe("ci-renovate-sync.yml push job", () => {
  test("applies an action change, which the app token pushes without a workflows permission", () => {
    const { dir, patch } = pushCheckout({
      ".github/actions/setup/action.yml": "name: x\n",
    });

    const apply = runStep(renovateSync, APPLY, dir, {
      PATCH: patch,
    });

    assert.equal(apply.status, 0, apply.stdout);
    assert.equal(
      git(dir, "diff", "--cached", "--name-only"),
      ".github/actions/setup/action.yml",
    );
  });

  test("pushes nothing when the patch touches a workflow, the ones antelopejs-sync writes included, and lists it", () => {
    for (const path of [
      ".github/workflows/ci.yml",
      ".github/workflows/release.yml",
      ".github/workflows/next-sync.yml",
      ".github/workflows/deploy.yml",
      ".GitHub/Workflows/ci.yml",
      ".github/workflows/é.yml",
      '.github/workflows/a"b.yml',
    ]) {
      const { dir, patch } = pushCheckout({
        "AGENTS.md": "synced\n",
        [path]: "name: marker\n",
      });
      const summary = join(root, "summary.md");
      writeFileSync(summary, "");

      const apply = runStep(renovateSync, APPLY, dir, {
        PATCH: patch,
        GITHUB_STEP_SUMMARY: summary,
      });

      assert.notEqual(apply.status, 0, path);
      assert.match(
        apply.stdout,
        /::error::The sync output changes a workflow file; nothing pushed\./,
      );
      assert.ok(readText(summary).includes(`- ${path}\n`), path);
      assert.ok(!readText(summary).includes("- AGENTS.md"), path);
    }
  });
});

describe("ci-renovate-sync.yml push job refusals", () => {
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
      PATCH: patch,
      GITHUB_STEP_SUMMARY: join(root, "summary.md"),
    });

    assert.notEqual(apply.status, 0);
  });

  test("applies a sync output outside workflow paths", () => {
    const { dir, patch } = pushCheckout({ "AGENTS.md": "synced\n" });

    const apply = runStep(renovateSync, APPLY, dir, {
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
