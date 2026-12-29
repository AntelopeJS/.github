import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { keyValues as outputsOf } from "../../ci-tier/helpers/workflow.ts";
import {
  commitFiles,
  fakeNpm,
  git,
  hermeticGit,
  root,
  runStep,
  text,
} from "../workflows-helpers.ts";
import type { StepResult } from "../workflows-helpers.ts";

export interface ModeInputs {
  version: string;
  commit: string;
  pullRequest: string;
  preview: string;
  rehearsal: string;
}

export function resolveVersion(
  cwd: string,
  env: Record<string, string>,
): StepResult {
  return runStep(text, "Resolve release version", cwd, {
    ...hermeticGit,
    PATH: `${fakeNpm}:${process.env.PATH ?? ""}`,
    ...env,
  });
}

/** Options for running a full repin flow against a scratch bare remote. */
export interface RepinOptions {
  name: string;
  files: Record<string, string>;
  ranges: Record<string, string>;
  directory?: string;
  env?: Record<string, string>;
  setup?: (runner: string) => void;
  afterRanges?: (context: {
    runner: string;
    env: Record<string, string>;
  }) => void;
}

export function repinRun({
  name,
  files,
  ranges,
  directory = ".",
  env: extraEnv = {},
  setup,
  afterRanges,
}: RepinOptions) {
  const bare = join(root, `${name}-origin.git`);
  const seed = join(root, `${name}-seed`);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  git(root, "clone", "--quiet", bare, seed);
  commitFiles(seed, "chore: pin previews", files);
  git(seed, "push", "--quiet", "origin", "main");
  const runner = join(root, `${name}-runner`);
  git(root, "clone", "--quiet", bare, runner);
  setup?.(runner);
  const env = {
    ...hermeticGit,
    RUNNER_TEMP: join(root, `${name}-temp`),
    GITHUB_TOKEN: "token",
    MODE: "repin",
    ...extraEnv,
  };
  mkdirSync(env.RUNNER_TEMP);
  assert.equal(
    runStep(text, "Configure release identity", runner, env).status,
    0,
  );
  const applied = runStep(
    text,
    "Apply dependency ranges",
    join(runner, directory),
    { ...env, DEPENDENCY_RANGES: JSON.stringify(ranges) },
  );
  assert.equal(applied.status, 0, applied.stderr);
  afterRanges?.({ runner, env });
  assert.equal(
    runStep(text, "Stage stable dependencies", runner, {
      ...env,
      LOCKFILE: "pnpm-lock.yaml",
    }).status,
    0,
  );
  const pushed = runStep(text, "Push the stable ranges", runner, {
    ...env,
    MESSAGE: outputsOf(applied.outputs).message ?? "",
    GITHUB_REF_NAME: "main",
  });
  assert.equal(pushed.status, 0, pushed.stderr);
  return { bare, runner };
}

export function lockfile(
  spec: string,
  version: string,
  name = "@antelopejs/interface-database",
): string {
  return [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    dependencies:",
    `      '${name}':`,
    `        specifier: ${spec}`,
    `        version: ${version}`,
    "",
    "packages:",
    "",
    `  '${name}@${version}':`,
    "    resolution: {integrity: sha512-x}",
    "",
  ].join("\n");
}
