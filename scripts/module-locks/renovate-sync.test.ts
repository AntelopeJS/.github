import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { readText } from "./helpers/read.ts";
import { SYNC_PATH, syncRepository } from "./helpers/sync.ts";
import { git, runStep, write } from "./helpers/workflow.ts";
import {
  DETECT,
  SYNC,
  renovateBranch,
  renovateSync,
} from "./helpers/renovate-sync.ts";

describe("ci-renovate-sync.yml", () => {
  test("syncs a bump that only moves a lockfile, such as a patch of @antelopejs/core", () => {
    const dir = syncRepository("antelopejs-sync", "README.md");
    renovateBranch(dir, { "pnpm-lock.yaml": "core: 1.24.8\n" });

    assert.equal(
      runStep(renovateSync, DETECT, dir, { BASE_REF: "main" }).outputs.bumped,
      "true",
    );
  });

  test("leaves a bump that changes no manifest or lockfile alone", () => {
    const dir = syncRepository("antelopejs-sync", "README.md");
    renovateBranch(dir, { "README.md": "Tested with 1.24.8\n" });

    assert.equal(
      runStep(renovateSync, DETECT, dir, { BASE_REF: "main" }).outputs.bumped,
      undefined,
    );
  });

  test("runs the repository's own sync script, so its profile is the one its sync:check reads", () => {
    for (const [script, written] of [
      ["antelopejs-sync", "synced \n"],
      ["antelopejs-sync --profile template", "synced --profile template\n"],
    ]) {
      const dir = syncRepository(script, "AGENTS.md");

      const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

      assert.equal(sync.status, 0, sync.stdout);
      assert.equal(sync.outputs.changed, "true");
      assert.equal(readText(join(dir, "AGENTS.md")), written);
    }
  });

  test("runs only on a Renovate pull request from this repository", () => {
    const lines = renovateSync.split("\n");
    const start = lines.findIndex((line) => line.trim() === "if: >-");
    const condition = lines
      .slice(
        start + 1,
        lines.findIndex(
          (line, index) => index > start && line.trim().startsWith("runs-on:"),
        ),
      )
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#"))
      .join(" ")
      .replace(/==/g, "===");
    const runs = (event: string, head: string, fork: string): boolean =>
      runInNewContext(condition, {
        startsWith: (text: string, prefix: string) => text.startsWith(prefix),
        github: {
          event_name: event,
          head_ref: head,
          repository: "AntelopeJS/app",
          event: { pull_request: { head: { repo: { full_name: fork } } } },
        },
      }) === true;

    assert.equal(
      runs("pull_request", "renovate/oxfmt", "AntelopeJS/app"),
      true,
    );
    assert.equal(runs("pull_request", "fix/oxfmt", "AntelopeJS/app"), false);
    assert.equal(runs("pull_request", "renovate/oxfmt", "someone/app"), false);
    assert.equal(
      runs("merge_group", "renovate/oxfmt", "AntelopeJS/app"),
      false,
    );
  });

  test("changes nothing in a repository without a sync script", () => {
    const sync = runStep(
      renovateSync,
      SYNC,
      syncRepository(undefined, "AGENTS.md"),
      SYNC_PATH,
    );

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, undefined);
  });

  test("hands the sync output to the push job as a patch, workflow files included", () => {
    const dir = syncRepository(
      "antelopejs-sync",
      ".github/workflows/release.yml",
    );

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.match(
      readText(join(sync.temp, "renovate-sync.patch")),
      /\+\+\+ b\/\.github\/workflows\/release\.yml/,
    );
  });
});

/** A repository whose `format` script is `format`, with `source` as src/index.ts and `nested` as the format script of frontend-vue. */
const formatRepository = (
  format: string,
  source: string,
  nested = "oxfmt",
): string => {
  const dir = syncRepository(undefined, "AGENTS.md");
  write(dir, {
    "package.json": `${JSON.stringify({ name: "app", scripts: { format } })}\n`,
    "src/index.ts": source,
    "frontend-vue/package.json": `${JSON.stringify({ name: "vue", scripts: { format: nested } })}\n`,
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "format script");
  return dir;
};

describe("ci-renovate-sync.yml format script", () => {
  test("commits the reformat of an oxfmt bump, so the pull request lands with the files it formats", () => {
    const dir = formatRepository(
      "printf 'export const a = [1, 2];\\n' > src/index.ts",
      "export const a = [\n  1,\n  2\n];\n",
    );

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.equal(
      readText(join(dir, "src/index.ts")),
      "export const a = [1, 2];\n",
    );
  });

  test("formats after the sync, so the reformat of a file the sync wrote lands with it", () => {
    const dir = syncRepository("antelopejs-sync", "AGENTS.md");
    write(dir, {
      "package.json": `${JSON.stringify({ name: "app", scripts: { sync: "antelopejs-sync", format: "sed -i 's/  */ /g' AGENTS.md" } })}\n`,
      "AGENTS.md": "old\n",
    });
    git(dir, "commit", "-qam", "format script");
    write(dir, {
      "node_modules/.bin/antelopejs-sync":
        '#!/usr/bin/env bash\necho "synced    by  sync" > AGENTS.md\n',
    });

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.equal(readText(join(dir, "AGENTS.md")), "synced by sync\n");
  });

  test("commits nothing when the format script leaves every file as it is", () => {
    const dir = formatRepository("true", "export const a = 1;\n");

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, undefined);
  });

  test("commits a formatter rewrite that changes more than whitespace, such as a quote or comma rewrite", () => {
    const dir = formatRepository(
      "printf 'export const a = \"x\";\\n' > src/index.ts",
      "export const a = 'x';\n",
    );

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.equal(
      readText(join(dir, "src/index.ts")),
      'export const a = "x";\n',
    );
  });

  test("pushes nothing when the format script runs a lint fix, adds, deletes or changes the mode of a file", () => {
    for (const format of [
      "oxlint --fix; printf 'export const a = 1;\\n' > src/index.ts",
      "rm src/index.ts",
      "echo x > src/new.ts",
      "chmod +x src/index.ts",
    ]) {
      const dir = formatRepository(format, "export let a = 1;\n");

      const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

      assert.notEqual(sync.status, 0, format);
      assert.match(
        sync.stdout,
        /::error::The format script changes more than a formatter rewrites/,
      );
      assert.equal(sync.outputs.changed, undefined);
    }
  });

  test("pushes nothing when the format script calls a script that runs a lint fix", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    const scripts = { format: "pnpm run fix && oxfmt", fix: "oxlint --fix" };
    write(dir, {
      "package.json": `${JSON.stringify({ name: "app", scripts })}\n`,
      "src/index.ts": "export let a = 1;\n",
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "format script");
    write(dir, {
      "node_modules/.bin/oxlint":
        "#!/usr/bin/env bash\necho 'export const a = 1;' > src/index.ts\n",
      "node_modules/.bin/oxfmt": "#!/usr/bin/env bash\ntrue\n",
    });
    for (const tool of ["oxlint", "oxfmt"])
      chmodSync(join(dir, "node_modules/.bin", tool), 0o755);

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.notEqual(sync.status, 0, sync.stdout);
    assert.match(
      sync.stdout,
      /::error::The format script changes more than a formatter rewrites/,
    );
    assert.equal(sync.outputs.changed, undefined);
  });
});

describe("ci-renovate-sync.yml format script that runs a linter", () => {
  test("pushes nothing when it runs a lint fix through the format script of another folder", () => {
    for (const nested of [
      "pnpm --dir frontend-vue format",
      "pnpm -C frontend-vue run format",
      "cd frontend-vue && pnpm format",
    ])
      for (const [script, pushed] of [
        ["prettier --write .", true],
        ["eslint --fix", false],
      ] as const) {
        const dir = formatRepository(
          `printf 'export const a = 1;\\n' > src/index.ts; ${nested}`,
          "export let a = 1;\n",
          script,
        );

        const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

        assert.equal(sync.status === 0, pushed, `${nested}: ${script}`);
      }
  });

  test("commits a lint fix that changes only whitespace and line breaks", () => {
    const dir = formatRepository(
      "oxlint --fix; printf 'export let a = [1];\\n' > src/index.ts",
      "export let a = [\n  1\n];\n",
    );

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
  });
});
