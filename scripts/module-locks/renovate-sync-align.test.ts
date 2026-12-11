import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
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
  const consumer = (bumped: boolean) => {
    const dir = repository({
      "package.json": manifest("~0.11.0"),
      "pnpm-lock.yaml": "a\n",
    });
    write(dir, {
      "node_modules/@antelopejs/tooling-configs/package.json": `${JSON.stringify({ peerDependencies: { oxfmt: "^0.81.0 || ^0.82.0", oxlint: "1.96.0 || 1.98.0" } })}\n`,
    });
    git(dir, "checkout", "-qb", "renovate/antelopejs-tooling-configs");
    write(
      dir,
      bumped
        ? { "package.json": manifest("~0.12.0") }
        : { "pnpm-lock.yaml": "b\n" },
    );
    git(dir, "commit", "-qam", "chore(deps): bump");
    const bin = join(dir, "..", `npm-bin-${nextRun()}`);
    mkdirSync(bin);
    writeFileSync(
      join(bin, "npm"),
      `#!/usr/bin/env bash\ncase "$2" in oxfmt@*) echo '["0.81.0","0.82.1"]';; oxlint@*) echo '"1.98.0"';; esac\n`,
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

  test("leaves oxfmt and oxlint alone when the pull request does not bump tooling-configs", () => {
    const { dir, env } = consumer(false);

    const align = runStep(renovateSync, ALIGN, dir, env);

    assert.equal(align.status, 0, align.stdout + align.stderr);
    assert.equal(readText(join(dir, "package.json")), manifest("~0.11.0"));
  });
});
