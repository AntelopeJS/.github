import assert from "node:assert/strict";
import { join } from "node:path";
import { isJsonObject } from "../json.ts";
import type { Json, JsonObject } from "../json.ts";
import {
  commitFiles,
  evaluate,
  fakeNpm,
  git,
  hermeticGit,
  root,
  runStep,
  stepOf,
  text,
} from "../workflows-helpers.ts";
import type { Evaluated, StepResult } from "../workflows-helpers.ts";
import { ghOnly, recordingNpm } from "../workflows-release-it.ts";

export const outputOf = (outputs: string, name: string): string =>
  new RegExp(`^${name}=(.*)$`, "m").exec(outputs)?.[1] ?? "";
export const condition = (step: string): string =>
  /^ {8}if: (.*)$/m.exec(stepOf(text, step))?.[1] ?? "";
export const objectOf = (value: Json | undefined): JsonObject => {
  assert.ok(isJsonObject(value), JSON.stringify(value));
  return value;
};

export interface Outputs {
  app?: string;
  message?: string;
  version?: string;
}

export function runs(
  step: string,
  mode: string,
  outputs: Outputs = {},
): Evaluated {
  const { app = "", message = "", version = "1.0.0" } = outputs;
  const steps = {
    mode: { outputs: { mode } },
    version: { outputs: { version } },
    credentials: { outputs: { app } },
    ranges: { outputs: { message } },
  };
  return evaluate(condition(step), {
    steps,
    inputs: {
      registry: "public",
      "install-core": false,
      "rehearsal-commands": "pnpm run checks",
    },
  });
}

export const jobSteps = [
  "Configure release identity",
  "Write the README ranges script",
  "Write release notes",
  "Publish stable release",
  "Run the rehearsal commands on the bumped tree",
];
let checkouts = 0;

export interface Checkout {
  runner: string;
  bare: string;
}

export function pullRequest(files: Record<string, string>): Checkout {
  checkouts += 1;
  const bare = join(root, `rehearsal-${checkouts}.git`);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  const runner = join(root, `rehearsal-${checkouts}-runner`);
  git(root, "clone", "--quiet", bare, runner);
  commitFiles(runner, "feat: first", {
    ".gitignore": "node_modules\npnpm-lock.yaml\n",
    "synced.txt": "0.4.2",
    "sync.mjs":
      'import { readFileSync, writeFileSync } from "node:fs";\nwriteFileSync("synced.txt", JSON.parse(readFileSync("package.json", "utf8")).version);\n',
    "hook.sh":
      'echo before:init >> "$HOOK_LOG"\ngit config --local --get-all http.https://github.com/.extraheader >> "$HOOK_LOG" || true\n',
    ...files,
  });
  git(runner, "tag", "v0.4.2");
  git(runner, "push", "--quiet", "origin", "main", "--tags");
  git(runner, "checkout", "--quiet", "--detach");
  return { runner, bare };
}

export const remote = (bare: string): string =>
  git(bare, "for-each-ref", "--format=%(refname) %(objectname)");

export interface Rehearsal {
  mode: string;
  version: string;
  ran: string[];
  failed?: string;
  result?: StepResult;
  log: string;
}

export function rehearse(runner: string, commands: string): Rehearsal {
  const log = join(root, `rehearsal-${checkouts}`);
  const env = {
    ...hermeticGit,
    PATH: `${recordingNpm}:${ghOnly}:${process.env.PATH ?? ""}`,
    FAKE_GH_DOWN: "1",
    NPM_PUBLISH_LOG: `${log}-npm-publish.log`,
    HOOK_LOG: `${log}-hooks.log`,
    REHEARSAL_LOG: `${log}-commands.log`,
    REHEARSAL_COMMANDS: commands,
    GITHUB_REPOSITORY: "AntelopeJS/x",
    GITHUB_REF_NAME: "12/merge",
    DEFAULT_BRANCH: "main",
  };
  const pullRequestEvent = {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_REF: "refs/pull/12/merge",
    PULL_REQUEST: "12",
    PREVIEW: "false",
    REHEARSAL: "true",
    RELEASE_VERSION: "",
    RELEASE_COMMIT: "",
  };
  const mode = outputOf(
    runStep(text, "Resolve release mode", runner, {
      ...env,
      ...pullRequestEvent,
    }).outputs,
    "mode",
  );
  const resolved = runStep(text, "Resolve release version", runner, {
    ...env,
    PATH: `${fakeNpm}:${env.PATH}`,
    MODE: mode,
    RELEASE_VERSION: "",
    PULL_REQUEST: "12",
    FAKE_LATEST: "0.4.2",
  });
  const version = outputOf(resolved.outputs, "version");
  const ran: string[] = [];
  for (const step of jobSteps) {
    if (!text.includes(`\n      - name: ${step}\n`))
      return { mode, version, ran, failed: `${step} is missing`, log };
    if (runs(step, mode, { version }) !== true) continue;
    ran.push(step);
    const result = runStep(text, step, runner, {
      ...env,
      MODE: mode,
      RELEASE_VERSION: version,
    });
    if (result.status !== 0)
      return { mode, version, ran, failed: step, result, log };
  }
  return { mode, version, ran, log };
}

export const output = (rehearsal: Rehearsal): string =>
  `${rehearsal.failed}\n${rehearsal.result?.stdout}${rehearsal.result?.stderr}`;
