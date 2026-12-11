import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { repoFile, repository, runStep, write } from "./helpers/workflow.ts";
import { nestedWorkspace, workspacePnpm } from "./helpers/workspaces.ts";

const refresh = repoFile(".github/workflows/module-locks-refresh.yml");

const MOVE =
  "Move each locked @antelopejs package to the newest release its range accepts, then dedupe so lockfile:singletons holds, in the root and in each nested workspace with its own lockfile";

describe("module-locks-refresh.yml moves locked packages inside their ranges", () => {
  test("moves the locked @antelopejs packages inside their ranges, then dedupes, in the root and in each nested workspace with its own lockfile", () => {
    const dir = repository({
      "package.json": '{"name":"app"}\n',
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "pnpm-lock.yaml": "importers: [.]\n",
      ...nestedWorkspace("playground"),
      "packages/bare/package.json": '{"name":"nested"}\n',
      "packages/bare/pnpm-workspace.yaml": "packages:\n  - .\n",
    });
    const pnpm = workspacePnpm();

    const move = runStep(refresh, MOVE, dir, pnpm.env);

    assert.equal(move.status, 0, move.stdout + move.stderr);
    assert.deepEqual(pnpm.calls(), [
      ". update -r @antelopejs/* --lockfile-only --no-save --reporter=silent",
      ". dedupe --lockfile-only --reporter=silent",
      "playground update -r @antelopejs/* --lockfile-only --no-save --reporter=silent",
      "playground dedupe --lockfile-only --reporter=silent",
    ]);
  });

  test("fails when a workspace's update fails, and dedupes nothing after it", () => {
    const dir = repository({
      "pnpm-lock.yaml": "importers: [.]\n",
      ...nestedWorkspace("playground"),
    });
    write(dir, { broken: "" });
    const pnpm = workspacePnpm();

    assert.notEqual(runStep(refresh, MOVE, dir, pnpm.env).status, 0);
    assert.deepEqual(pnpm.calls(), [
      ". update -r @antelopejs/* --lockfile-only --no-save --reporter=silent",
    ]);
  });
});
