import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "../release-train/helpers/read.ts";
import { repository, runStep, git, write } from "./helpers/workflow.ts";
import {
  nestedWorkspace,
  WORKSPACE_LOCK,
  workspacePnpm,
} from "./helpers/workspaces.ts";
import {
  FOLLOW,
  RELOCK,
  UPDATE,
  installAjs,
  refresh,
} from "./helpers/module-locks.ts";

describe("module-locks-refresh.yml test configurations", () => {
  const config = (versions: Record<string, string>): string =>
    Object.entries(versions)
      .map(
        ([name, version]) =>
          `source: {\n  type: "package",\n  package: "@antelopejs/${name}",\n  version: "${version}",\n},\n`,
      )
      .join("");

  test("moves src/test/antelope.test.ts only where the update moved a version its range no longer accepts, as cloud#995 needed", () => {
    const dir = repository({
      "antelope.config.ts": config({
        dms: "0.28.0",
        redis: "1.2.0",
        "auth-jwt": "1.2.0",
        mongodb: "1.9.1",
        api: ">=1.7.0 <1.8.0",
      }),
      "src/test/antelope.test.ts": config({
        dms: "0.28.0",
        redis: "~1.2.0",
        "auth-jwt": "~1.2.0",
        mongodb: "1.9.0",
        api: ">=1.7.0 <1.9.0",
      }),
      "e2e/playground/antelope.config.ts": config({ dms: "0.28.0" }),
    });
    installAjs(
      dir,
      `sed -i 's/0\\.28\\.0/0.28.1/; /redis/{n;s/1\\.2\\.0/1.3.0/}; /auth-jwt/{n;s/1\\.2\\.0/1.2.1/}; s/<1\\.8\\.0/<1.9.0/' "$6/antelope.config.ts"`,
    );
    const env = { PROJECTS: ".\ne2e/playground" };

    assert.equal(runStep(refresh, UPDATE, dir, env).status, 0);
    const follow = runStep(refresh, FOLLOW, dir, env);

    assert.equal(follow.status, 0, follow.stdout + follow.stderr);
    assert.equal(
      readText(join(dir, "src/test/antelope.test.ts")),
      config({
        dms: "0.28.1",
        redis: "~1.3.0",
        "auth-jwt": "~1.2.0",
        mongodb: "1.9.0",
        api: ">=1.7.0 <1.9.0",
      }),
    );
  });
});

describe("module-locks-refresh.yml nested workspaces", () => {
  test("locks again a nested workspace whose lockfile the root install rewrote, and no other, as dms-marketing#222 needed", () => {
    const dir = repository({
      ...nestedWorkspace("packages/dms-marketing", WORKSPACE_LOCK),
      ...nestedWorkspace("packages/dms-marketing/playground"),
    });
    write(dir, { "packages/dms-marketing/pnpm-lock.yaml": "importers: [.]\n" });
    const pnpm = workspacePnpm();

    const relock = runStep(refresh, RELOCK, dir, pnpm.env);

    assert.equal(relock.status, 0, relock.stdout + relock.stderr);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.deepEqual(pnpm.calls(), [
      "packages/dms-marketing install --lockfile-only --reporter=silent",
    ]);
  });

  test("locks again a nested workspace whose package.json moved, even when the root install left its lockfile alone", () => {
    const dir = repository(nestedWorkspace("packages/interface"));
    write(dir, {
      "packages/interface/package.json": '{"name":"nested","version":"1"}\n',
    });
    const pnpm = workspacePnpm();

    assert.equal(runStep(refresh, RELOCK, dir, pnpm.env).status, 0);
    assert.deepEqual(pnpm.calls(), [
      "packages/interface install --lockfile-only --reporter=silent",
    ]);
  });

  test("skips a nested workspace that tracks no pnpm-lock.yaml, and reads a folder named with glob characters literally", () => {
    const dir = repository({
      "packages/bare/package.json": '{"name":"nested"}\n',
      "packages/bare/pnpm-workspace.yaml": "packages:\n  - .\n",
      ...nestedWorkspace("packages/a[1]"),
      "packages/a[1]/sub/package.json": '{"name":"sub"}\n',
      ...nestedWorkspace("packages/!odd dir"),
    });
    write(dir, {
      "packages/bare/package.json": '{"name":"nested","version":"1"}\n',
      "packages/a[1]/sub/package.json": '{"name":"sub","version":"1"}\n',
      "packages/!odd dir/package.json": '{"name":"nested","version":"1"}\n',
    });
    const pnpm = workspacePnpm();

    assert.equal(runStep(refresh, RELOCK, dir, pnpm.env).status, 0);
    assert.deepEqual(pnpm.calls().sort(), [
      "packages/!odd dir install --lockfile-only --reporter=silent",
      "packages/a[1] install --lockfile-only --reporter=silent",
    ]);
    assert.ok(!existsSync(join(dir, "packages/bare/pnpm-lock.yaml")));
  });
});
