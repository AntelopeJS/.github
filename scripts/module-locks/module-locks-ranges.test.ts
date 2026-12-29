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
  RAISE,
  RELOCK,
  UPDATE,
  installAjs,
  refresh,
} from "./helpers/module-locks.ts";

describe("module-locks-refresh.yml ranges", () => {
  test("raises a range the update moved in every other package.json that declares it, as dms#1297 needed for interface-dms", () => {
    const OLD = ">=0.4.3 <0.5.0";
    const NEW = ">=0.4.5 <0.5.0";
    const manifest = (
      sections: Record<string, Record<string, string>>,
    ): string => `${JSON.stringify({ name: "x", ...sections }, null, 2)}\n`;
    const dir = repository({
      "packages/dms/package.json": manifest({
        dependencies: { "@antelopejs/interface-database": OLD, zod: "^4.5.0" },
      }),
      "packages/dms/playground/antelope.config.ts": "export default {};\n",
      "packages/interface-dms/package.json": manifest({
        peerDependencies: { "@antelopejs/interface-database": OLD },
        devDependencies: {
          "@antelopejs/interface-database": OLD,
          zod: "^4.0.0",
        },
      }),
      "packages/legacy/package.json": manifest({
        dependencies: { "@antelopejs/interface-database": "^0.4.0" },
      }),
    });
    installAjs(dir, `sed -i 's/${OLD}/${NEW}/' packages/dms/package.json`);
    const pnpm = workspacePnpm();

    assert.equal(
      runStep(refresh, UPDATE, dir, { PROJECTS: "packages/dms/playground" })
        .status,
      0,
    );
    const raise = runStep(refresh, RAISE, dir, pnpm.env);

    assert.equal(raise.status, 0, raise.stdout + raise.stderr);
    assert.equal(
      readText(join(dir, "packages/interface-dms/package.json")),
      manifest({
        peerDependencies: { "@antelopejs/interface-database": NEW },
        devDependencies: {
          "@antelopejs/interface-database": NEW,
          zod: "^4.0.0",
        },
      }),
    );
    assert.equal(
      git(dir, "status", "--porcelain"),
      "M packages/dms/package.json\n M packages/interface-dms/package.json",
    );
    assert.deepEqual(pnpm.calls(), [
      ". install --lockfile-only --reporter=silent",
    ]);
  });

  test("raises a sibling to the range the update chose, and never moves a range the update already moved", () => {
    const manifest = (range: string): string =>
      `${JSON.stringify({ name: "x", dependencies: { "@antelopejs/interface-core": range } }, null, 2)}\n`;
    const dir = repository({
      "a/package.json": manifest("1.0.0"),
      "b/package.json": manifest("2.0.0"),
      "c/package.json": manifest("1.0.0"),
    });
    installAjs(
      dir,
      "sed -i 's/1.0.0/2.0.0/' a/package.json\nsed -i 's/2.0.0/3.0.0/' b/package.json",
    );

    assert.equal(runStep(refresh, UPDATE, dir, { PROJECTS: "." }).status, 0);
    const raise = runStep(refresh, RAISE, dir, workspacePnpm().env);

    assert.equal(raise.status, 0, raise.stdout + raise.stderr);
    assert.deepEqual(
      ["a", "b", "c"].map((folder) =>
        readText(join(dir, folder, "package.json")),
      ),
      [manifest("2.0.0"), manifest("3.0.0"), manifest("2.0.0")],
    );
  });
});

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
  test("leaves every manifest and the lockfile alone when the update moved no range", () => {
    const dir = repository({
      "package.json":
        '{"name":"app","dependencies":{"@antelopejs/interface-core":">=0.5.2 <0.6.0"}}\n',
      "packages/a/package.json": "not json\n",
    });
    const pnpm = workspacePnpm();

    const raise = runStep(refresh, RAISE, dir, pnpm.env);

    assert.equal(raise.status, 0, raise.stdout + raise.stderr);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.deepEqual(pnpm.calls(), []);
  });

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
    });
    write(dir, {
      "packages/bare/package.json": '{"name":"nested","version":"1"}\n',
      "packages/a[1]/package.json": '{"name":"nested","version":"1"}\n',
    });
    const pnpm = workspacePnpm();

    assert.equal(runStep(refresh, RELOCK, dir, pnpm.env).status, 0);
    assert.deepEqual(pnpm.calls(), [
      "packages/a[1] install --lockfile-only --reporter=silent",
    ]);
    assert.ok(!existsSync(join(dir, "packages/bare/pnpm-lock.yaml")));
  });
});
