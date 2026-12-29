import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "../release-train/helpers/read.ts";
import { repository, root, runStep, runs, git } from "./helpers/workflow.ts";
import { SYNC_PATH, syncRepository } from "./helpers/sync.ts";
import {
  BRANCH,
  DESCRIBE,
  REFRESH_SYNC,
  UPDATE,
  installAjs,
  lock,
  refresh,
  refreshRun,
} from "./helpers/module-locks.ts";

describe("module-locks-refresh.yml", () => {
  test("proposes a module whose lock moved to a newer version", () => {
    const dir = repository({
      ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      ...lock("antelope-lock", "@antelopejs/mongodb@2.0.0"),
    });
    const log = installAjs(
      dir,
      "rm -r antelope-lock/@antelopejs/api@1.0.0\nmkdir -p antelope-lock/@antelopejs/api@1.1.0\necho new > antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
    );

    const { update, describe, body } = refreshRun(dir, ".");

    assert.equal(update.status, 0, update.stderr);
    assert.equal(readText(log), "project modules update --fix -p .\n");
    assert.equal(describe.status, 0, describe.stderr);
    assert.equal(describe.outputs.state, "changed");
    assert.match(
      body,
      /^\| `antelope-lock` \| `@antelopejs\/api` \| `1\.0\.0` \| `1\.1\.0` \|$/m,
    );
    assert.doesNotMatch(body, /mongodb/);
    assert.ok(
      readText(
        join(root, `runner-${runs}`, "module-locks", "refresh.patch"),
      ).includes("api@1.1.0/pnpm-lock.yaml"),
    );
  });

  test("runs the update a second time when the first run fails, and fails when both do", () => {
    const dir = repository(lock("antelope-lock", "@antelopejs/api@1.0.0"));
    const log = installAjs(
      dir,
      `if [ ! -e "${join(dir, "node_modules", "failed")}" ]; then touch "${join(dir, "node_modules", "failed")}"; exit 1; fi`,
    );

    assert.equal(runStep(refresh, UPDATE, dir, { PROJECTS: "." }).status, 0);
    assert.equal(readText(log).split("\n").filter(Boolean).length, 2);

    installAjs(dir, "exit 1");
    assert.notEqual(runStep(refresh, UPDATE, dir, { PROJECTS: "." }).status, 0);
  });

  test("refreshes a project in a subfolder with the ajs of a folder above it, and lists a lock resolved again", () => {
    const dir = repository({
      "packages/app/antelope.config.ts": "export default {};\n",
      ...lock("packages/app/antelope-lock", "@antelopejs/auth-jwt@1.1.0"),
    });
    const log = installAjs(
      dir,
      "echo again > packages/app/antelope-lock/@antelopejs/auth-jwt@1.1.0/pnpm-lock.yaml",
    );

    const { update, describe, body } = refreshRun(dir, "packages/app\n");

    assert.equal(update.status, 0, update.stderr);
    assert.equal(
      readText(log),
      "project modules update --fix -p packages/app\n",
    );
    assert.equal(describe.outputs.state, "changed");
    assert.match(
      body,
      /^- `packages\/app\/antelope-lock\/@antelopejs\/auth-jwt@1\.1\.0`$/m,
    );
    assert.doesNotMatch(body, /\| Lock folder \|/);
  });

  test("shows a range the update moved", () => {
    const dir = repository({
      "antelope.config.ts": 'version: "^1.0.0"\n',
      ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
    });
    installAjs(
      dir,
      "echo 'version: \"^2.0.0\"' > antelope.config.ts\nrm -r antelope-lock/@antelopejs/api@1.0.0\nmkdir antelope-lock/@antelopejs/api@2.0.0\necho new > antelope-lock/@antelopejs/api@2.0.0/pnpm-lock.yaml",
    );

    const { body } = refreshRun(dir, ".");

    assert.match(body, /A release outside a range moved these ranges/);
    assert.match(body, /^\+version: "\^2\.0\.0"$/m);
  });
});

describe("module-locks-refresh.yml runs and reports", () => {
  test("reports current when nothing changed", () => {
    const dir = repository(lock("antelope-lock", "@antelopejs/api@1.0.0"));
    installAjs(dir, "true");

    const { describe, body } = refreshRun(dir, ".");

    assert.equal(describe.status, 0, describe.stderr);
    assert.equal(describe.outputs.state, "current");
    assert.equal(body, "");
  });

  test("reports proposed when the branch already holds the same refresh", () => {
    const dir = repository(lock("antelope-lock", "@antelopejs/api@1.0.0"));
    installAjs(
      dir,
      "echo again > antelope-lock/@antelopejs/api@1.0.0/pnpm-lock.yaml",
    );
    assert.equal(refreshRun(dir, ".").describe.outputs.state, "changed");
    git(dir, "commit", "-qm", "refresh");
    git(dir, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
    git(dir, "reset", "-q", "--hard", "HEAD~1");

    assert.equal(refreshRun(dir, ".").describe.outputs.state, "proposed");
  });

  test("refreshes every project even when ajs reads its standard input", () => {
    const dir = repository({
      "a/antelope.config.ts": "",
      "b/antelope.config.ts": "",
    });
    const log = installAjs(dir, "cat > /dev/null");

    assert.equal(
      runStep(refresh, UPDATE, dir, { PROJECTS: "a\nb\n" }).status,
      0,
    );
    assert.equal(
      readText(log),
      "project modules update --fix -p a\nproject modules update --fix -p b\n",
    );
  });

  test("proposes the files the repository's sync script writes after the refresh", () => {
    const dir = syncRepository("antelopejs-sync", "README.md");

    const sync = runStep(refresh, REFRESH_SYNC, dir, SYNC_PATH);
    const describe = runStep(refresh, DESCRIBE, dir, {
      GH_TOKEN: "unused",
      BRANCH,
    });

    assert.equal(sync.status, 0, sync.stderr);
    assert.equal(describe.outputs.state, "changed");
    assert.match(
      readText(join(root, `runner-${runs}`, "module-locks", "refresh.patch")),
      /^\+synced $/m,
    );
  });

  test("fails with the fix when no folder holds node_modules/.bin/ajs", () => {
    const dir = repository({
      "playground/antelope.config.ts": "export default {};\n",
    });

    const update = runStep(refresh, UPDATE, dir, { PROJECTS: "playground" });

    assert.notEqual(update.status, 0);
    assert.match(
      update.stdout,
      /::error::No node_modules\/\.bin\/ajs in playground or a folder above it/,
    );
  });
});
