import assert from "node:assert/strict";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import {
  isList,
  isObject,
  isText,
  parseJson,
  type JsonObject,
} from "../ci-metrics/json.ts";
import { readText } from "../release-train/helpers/read.ts";
import {
  git,
  nextRun,
  repository,
  root,
  runStep,
  write,
} from "./helpers/workflow.ts";
import {
  COLLECT,
  COPY,
  INSTALL,
  PRUNE,
  RECORDED,
  RUN,
  installAjs,
  lock,
  renovate,
} from "./helpers/module-locks.ts";

const config = (dms: string): string =>
  `package: "@antelopejs/dms",\n  version: "${dms}",\n`;

/** A template-dms-demo Renovate branch that bumps @antelopejs/dms from 0.31.1 to 0.31.5, as on template-dms-demo#306. */
function templateBump(): string {
  const dir = repository({
    "antelope.config.ts": config("0.31.1"),
    ...lock("antelope-lock", "@antelopejs/dms@0.31.1"),
  });
  git(dir, "checkout", "-qb", "renovate/antelopejs-packages");
  write(dir, { "antelope.config.ts": config("0.31.5") });
  git(dir, "commit", "-qam", "bump");
  return dir;
}

/** The RUNNER_TEMP of the job that commits, holding the files the job that installs uploaded from `temp`. */
function handOver(temp: string): string {
  const next = join(root, `handover-${nextRun()}`);
  mkdirSync(next);
  cpSync(
    join(temp, "module-locks-projects"),
    join(next, "module-locks-artifacts"),
    { recursive: true },
  );
  return next;
}

/** The job `id` of the workflow, as JSON. */
function job(id: string): JsonObject {
  const workflow = parseJson(JSON.stringify(parse(renovate)));
  assert.ok(isObject(workflow) && isObject(workflow.jobs));
  const found = new Map(Object.entries(workflow.jobs)).get(id);
  assert.ok(isObject(found), id);
  return found;
}

describe("module-locks-renovate.yml jobs", () => {
  test("the job that installs and runs the bumped packages reads no secret, mints no token and only reads the repository", () => {
    const record = job("record");

    assert.match(JSON.stringify(record), /pnpm install/);
    assert.doesNotMatch(
      JSON.stringify(record),
      /secrets|create-github-app-token|github\.token/,
    );
    assert.deepEqual(record.permissions, { contents: "read" });
    assert.equal("secrets" in record || "env" in record, false);
  });

  test("the job that reads the app key sets up and runs nothing from the pull request", () => {
    const commit = job("module-locks");
    assert.equal(commit.name, "Commit the module locks");
    assert.match(JSON.stringify(commit), /secrets\.RELEASE_APP_PRIVATE_KEY/);
    assert.ok(isList(commit.steps));
    const steps = commit.steps.filter(isObject);

    assert.deepEqual(
      steps.flatMap(({ uses }) =>
        isText(uses) ? [uses.replace(/@.*/, "")] : [],
      ),
      [
        "actions/checkout",
        "actions/download-artifact",
        "actions/create-github-app-token",
        "AntelopeJS/.github/.github/actions/push-head-branch",
      ],
    );
    for (const { run } of steps)
      assert.doesNotMatch(
        isText(run) ? run : "",
        /(?:^|[;&|(])[ \t]*(?:pnpm|npm|npx|corepack|node|bash|sh)[ \t]|node_modules|\.\/[\w-]/m,
      );
  });

  test("the commit job runs after a recording that succeeded or was skipped, and never after one that failed or was cancelled", () => {
    const { if: condition, needs } = job("module-locks");
    assert.ok(isText(condition));
    const expression = condition.replace(/==/g, "===");
    const runs = (result: string, event = "pull_request"): boolean =>
      runInNewContext(expression, {
        cancelled: () => false,
        needs: { record: { result } },
        startsWith: (text: string, prefix: string) => text.startsWith(prefix),
        github: {
          event_name: event,
          head_ref: "renovate/antelopejs-packages",
          repository: "AntelopeJS/app",
          event: {
            pull_request: { head: { repo: { full_name: "AntelopeJS/app" } } },
          },
        },
      }) === true;

    assert.equal(needs, "record");
    assert.equal(runs("success"), true);
    assert.equal(runs("skipped"), true);
    assert.equal(runs("failure"), false);
    assert.equal(runs("cancelled"), false);
    assert.equal(runs("skipped", "merge_group"), false);
  });
});

describe("module-locks-renovate.yml projects", () => {
  test("records the locks of each project with ajs project modules install, so a repository whose tests build in a clone gets them, and deletes the lock the bump replaced", () => {
    const recorder = templateBump();
    const log = installAjs(
      recorder,
      'mkdir -p antelope-lock/@antelopejs/dms@0.31.5 && echo "{}" > antelope-lock/@antelopejs/dms@0.31.5/package-lock.json; echo marker > antelope.config.ts',
    );

    const install = runStep(renovate, INSTALL, recorder, { PROJECTS: ".\n" });
    assert.equal(install.status, 0, install.stderr);
    assert.equal(readText(log), "project modules install -p .\n");
    const collect = runStep(renovate, COLLECT, recorder);
    assert.equal(collect.status, 0, collect.stderr);
    assert.equal(collect.outputs.recorded, "true");

    const dir = templateBump();
    const copy = runStep(renovate, COPY, dir, {
      RUNNER_TEMP: handOver(collect.temp),
    });
    assert.equal(copy.status, 0, copy.stdout);

    const prune = runStep(renovate, PRUNE, dir, { BASE_REF: "main" });
    assert.equal(prune.status, 0, prune.stderr);
    assert.equal(
      git(dir, "status", "--porcelain", "--untracked-files=all"),
      [
        "D  antelope-lock/@antelopejs/dms@0.31.1/pnpm-lock.yaml",
        "?? antelope-lock/@antelopejs/dms@0.31.5/package-lock.json",
      ].join("\n"),
    );
  });

  test("fails when a project has no ajs, and when the install fails", () => {
    const dir = templateBump();
    const missing = runStep(renovate, INSTALL, dir, { PROJECTS: "." });
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /::error::No node_modules\/\.bin\/ajs in \./);

    installAjs(dir, "exit 3");
    assert.notEqual(
      runStep(renovate, INSTALL, dir, { PROJECTS: "." }).status,
      0,
    );
  });

  test("uploads nothing when the install recorded no new lock", () => {
    const collect = runStep(renovate, COLLECT, templateBump());

    assert.equal(collect.status, 0, collect.stderr);
    assert.equal(collect.outputs.recorded, undefined);
  });

  test("has work only when a job of the run uploaded locks", () => {
    const work = (...names: string[]) => {
      const found = runStep(renovate, RECORDED, root, {
        GH_ARTIFACTS: JSON.stringify({
          artifacts: names.map((name) => ({ name })),
        }),
      });
      assert.equal(found.status, 0, found.stderr);
      return found.outputs.work;
    };

    assert.equal(work("module-locks-projects"), "true");
    assert.equal(work("other", "module-locks-1766-42"), "true");
    assert.equal(work("other"), undefined);
    assert.equal(work(), undefined);
  });

  test("never marks a lock commit Checks-Passed when the workflow recorded the locks itself, since no check ran with them", () => {
    const start = renovate.indexOf(`- name: ${RUN}`);
    assert.notEqual(start, -1);
    assert.match(
      renovate.slice(start, start + 200),
      /if: steps\.recorded\.outputs\.work == 'true' && inputs\.projects == ''/,
    );
  });
});
