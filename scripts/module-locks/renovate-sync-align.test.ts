import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "../release-train/helpers/read.ts";
import { ALIGN, renovateSync } from "./helpers/renovate-sync.ts";
import { SYNC_PATH } from "./helpers/sync.ts";
import {
  git,
  nextRun,
  repository,
  runStep,
  write,
} from "./helpers/workflow.ts";

describe("ci-renovate-sync.yml oxfmt and oxlint alignment", () => {
  const manifest = (toolingConfigs: string): string =>
    `${JSON.stringify({ name: "app", devDependencies: { "@antelopejs/tooling-configs": toolingConfigs, oxfmt: "0.81.0", oxlint: "1.96.0" } }, null, 2)}\n`;
  const consumer = (
    bumped: boolean,
    workspace: Record<string, string> = {},
  ) => {
    const dir = repository({
      "package.json": manifest("~0.11.0"),
      "pnpm-lock.yaml": "a\n",
      ...workspace,
    });
    write(dir, {
      "node_modules/@antelopejs/tooling-configs/package.json": `${JSON.stringify({ peerDependencies: { oxfmt: "^0.81.0 || ^0.82.0", oxlint: "1.96.0 || 1.98.0" } })}\n`,
    });
    git(dir, "checkout", "-qb", "renovate/antelopejs-packages");
    write(
      dir,
      bumped
        ? { "package.json": manifest("~0.12.0") }
        : { "pnpm-lock.yaml": "b\n" },
    );
    git(dir, "commit", "-qam", "chore(deps): bump");
    const bin = join(dir, "..", `npm-bin-${nextRun()}`);
    mkdirSync(bin);
    const hoursAgo = (hours: number): string =>
      new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const times = JSON.stringify({
      "0.81.0": hoursAgo(240),
      "0.82.0": hoursAgo(25),
      "0.82.1": hoursAgo(1),
      "1.98.0": hoursAgo(240),
    });
    writeFileSync(
      join(bin, "npm"),
      `#!/usr/bin/env bash\ncase "$2" in oxfmt@*) echo '["0.81.0","0.82.0","0.82.1"]';; oxlint@*) echo '"1.98.0"';; *) echo '${times}';; esac\n`,
    );
    chmodSync(join(bin, "npm"), 0o755);
    return {
      dir,
      env: { ...SYNC_PATH, PATH: `${bin}:${SYNC_PATH.PATH}`, BASE_REF: "main" },
    };
  };

  test("moves oxfmt and oxlint to the newest versions the new tooling-configs peers accept", () => {
    const { dir, env } = consumer(true);

    const align = runStep(renovateSync, ALIGN, dir, env);

    assert.equal(align.status, 0, align.stdout + align.stderr);
    assert.deepEqual(JSON.parse(readText(join(dir, "package.json"))), {
      name: "app",
      devDependencies: {
        "@antelopejs/tooling-configs": "~0.12.0",
        oxfmt: "0.82.1",
        oxlint: "1.98.0",
      },
    });
  });

  test("leaves out a version younger than the minimumReleaseAge of the repository, which pnpm refuses", () => {
    const { dir, env } = consumer(true, {
      "pnpm-workspace.yaml": "minimumReleaseAge: 1440\n",
    });

    const align = runStep(renovateSync, ALIGN, dir, env);

    assert.equal(align.status, 0, align.stdout + align.stderr);
    assert.match(readText(join(dir, "package.json")), /"oxfmt": "0\.82\.0"/);
  });

  test("leaves oxfmt and oxlint alone when the pull request does not bump tooling-configs", () => {
    const { dir, env } = consumer(false);

    const align = runStep(renovateSync, ALIGN, dir, env);

    assert.equal(align.status, 0, align.stdout + align.stderr);
    assert.equal(readText(join(dir, "package.json")), manifest("~0.11.0"));
  });
});
