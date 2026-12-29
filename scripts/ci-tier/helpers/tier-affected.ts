import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type Checkout,
  type Run,
  leg,
  nodeJob,
  pullRequest,
  repo,
  root,
  runStep,
} from "./harness.ts";
import { readText } from "../../release-train/helpers/read.ts";
import { type Context, interpolateAll, scope, step } from "./workflow.ts";

export const runTests = step(nodeJob, "Run tests");
export const runners = join(root, "runners");
mkdirSync(runners);
for (const name of ["vitest", "jest", "mocha"]) {
  writeFileSync(
    join(runners, name),
    ["#!/usr/bin/env bash", `echo "${name} $*" >> "$TEST_LOG"`].join("\n"),
    { mode: 0o755 },
  );
}

export interface ManifestFields {
  scripts?: { test: string };
  dependencies?: Record<string, string>;
}

export const manifest = (name: string, fields: ManifestFields = {}): string =>
  JSON.stringify({ name, version: "1.0.0", private: true, ...fields });
export const logging = (name: string) => ({
  scripts: { test: `echo ${name} >> "$TEST_LOG"` },
});
export const workspaceFiles = {
  "package.json": manifest("root", logging("root")),
  "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
  "packages/a/package.json": manifest("a", logging("a")),
  "packages/a/src/index.js": "base\n",
  "packages/b/package.json": manifest("b", {
    ...logging("b"),
    dependencies: { a: "workspace:*" },
  }),
  "packages/c/package.json": manifest("c", logging("c")),
  "packages/d/package.json": manifest("d"),
  "scripts/x.mjs": "base\n",
};
export const workspace = (name: string, changed: string[]): Checkout =>
  repo(name, workspaceFiles, changed);
export const single = (name: string, script: string): Checkout =>
  repo(
    name,
    {
      "package.json": manifest(name, { scripts: { test: script } }),
      "src/index.ts": "base\n",
    },
    ["src/index.ts"],
  );

export interface Outcome {
  run: Run;
  calls: string[];
  base: string;
}

export function runPullRequestTests(
  project: Checkout,
  github: (base: string) => Context,
  affectedTests = "true",
): Outcome {
  const pnpm = process.env.PNPM;
  assert.ok(pnpm, "PNPM names the pnpm 10 binary the affected tests drive");
  const picked = leg(github(project.base), {}, "all", project.cwd);
  const dir = mkdtempSync(join(root, "affected-"));
  const log = join(dir, "calls");
  const env = {
    ...interpolateAll(
      runTests.env,
      scope("inputs", { "affected-tests": affectedTests }),
    ),
    PATH: `${dirname(pnpm)}:${runners}:${process.env.PATH}`,
    HOME: dir,
    RUNNER_TEMP: dir,
    TEST_LOG: log,
    PRIMARY_LEG: "true",
    ANTELOPEJS_CI_TIER: picked.tier,
    ANTELOPEJS_TEST_BASE: picked["test-base"],
  };
  const run = runStep(runTests, project.cwd, env);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  return {
    run,
    calls: (existsSync(log) ? readText(log) : "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .sort(),
    base: project.base,
  };
}

export const pull = pullRequest("main", "feat/x");
