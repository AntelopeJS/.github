import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "../release-train/helpers/read.ts";
import { syncRepository } from "./helpers/sync.ts";
import { git, runStep, write } from "./helpers/workflow.ts";
import {
  nestedWorkspace,
  WORKSPACE_LOCK,
  workspacePnpm,
} from "./helpers/workspaces.ts";
import { INSTALL, SYNC, renovateSync } from "./helpers/renovate-sync.ts";

describe("ci-renovate-sync.yml nested workspaces", () => {
  test("installs each nested workspace the root install leaves without node_modules, so cloud's format script finds the prettier of frontend-vue", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, {
      ...nestedWorkspace("frontend-vue"),
      ...nestedWorkspace("packages/app"),
      "antelope-lock/@antelopejs/api@1.0.0/pnpm-lock.yaml":
        "lockfileVersion: '9.0'\n",
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    write(dir, { "packages/app/node_modules/.modules.yaml": "{}\n" });
    const pnpm = workspacePnpm();

    const install = runStep(renovateSync, INSTALL, dir, pnpm.env);

    assert.equal(install.status, 0, install.stdout + install.stderr);
    assert.deepEqual(pnpm.calls(), [
      ". install --frozen-lockfile --reporter=silent",
      "frontend-vue install --frozen-lockfile --reporter=silent",
    ]);
  });

  test("warns and goes on when a nested workspace fails to install, since the format script may never run in it", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, { ...nestedWorkspace("playground"), ...nestedWorkspace("web") });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    write(dir, { "playground/broken": "" });
    const pnpm = workspacePnpm();

    const install = runStep(renovateSync, INSTALL, dir, pnpm.env);

    assert.equal(install.status, 0, install.stdout + install.stderr);
    assert.ok(
      pnpm.calls().includes("web install --frozen-lockfile --reporter=silent"),
    );
    assert.match(
      install.stdout,
      /^::warning::pnpm install --frozen-lockfile failed in playground: a format script that runs there fails\.$/m,
    );
  });

  test("locks again a nested workspace whose lockfile the root install rewrote, so dms-marketing keeps the importers its pnpm-workspace.yaml lists", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, {
      ...nestedWorkspace("packages/dms-marketing", WORKSPACE_LOCK),
      ...nestedWorkspace("packages/dms-marketing/playground"),
      "package.json": `${JSON.stringify({ name: "app", scripts: { sync: "printf 'importers: [.]\\n' > packages/dms-marketing/pnpm-lock.yaml" } })}\n`,
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    const pnpm = workspacePnpm();

    const sync = runStep(renovateSync, SYNC, dir, pnpm.env);

    assert.equal(sync.status, 0, sync.stdout + sync.stderr);
    assert.equal(
      readText(join(dir, "packages/dms-marketing/pnpm-lock.yaml")),
      WORKSPACE_LOCK,
    );
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.ok(
      pnpm
        .calls()
        .includes(
          "packages/dms-marketing install --lockfile-only --reporter=silent",
        ),
    );
    assert.ok(
      !pnpm
        .calls()
        .some((call) => call.startsWith("packages/dms-marketing/playground ")),
    );
  });

  test("locks no nested workspace without a pnpm-lock.yaml, and reads a folder named with glob characters literally", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, {
      "packages/bare/package.json": '{"name":"nested"}\n',
      "packages/bare/pnpm-workspace.yaml": "packages:\n  - .\n",
      ...nestedWorkspace("packages/a[1]"),
      "packages/a[1]/sub/package.json": '{"name":"sub"}\n',
      ...nestedWorkspace("packages/!odd dir"),
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    write(dir, {
      "packages/bare/package.json": '{"name":"nested","version":"1"}\n',
      "packages/a[1]/sub/package.json": '{"name":"sub","version":"1"}\n',
      "packages/!odd dir/package.json": '{"name":"nested","version":"1"}\n',
    });
    const pnpm = workspacePnpm();

    const sync = runStep(renovateSync, SYNC, dir, pnpm.env);

    assert.equal(sync.status, 0, sync.stdout + sync.stderr);
    assert.ok(
      pnpm
        .calls()
        .includes("packages/a[1] install --lockfile-only --reporter=silent"),
    );
    assert.ok(
      pnpm
        .calls()
        .includes(
          "packages/!odd dir install --lockfile-only --reporter=silent",
        ),
    );
    assert.ok(!pnpm.calls().some((call) => call.startsWith("packages/bare ")));
    assert.ok(!existsSync(join(dir, "packages/bare/pnpm-lock.yaml")));
  });
});
