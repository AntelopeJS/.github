import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { git, repository, runStep, write } from "./helpers/workflow.ts";
import {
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

describe("module-locks-renovate.yml projects", () => {
  test("records the locks of each project with ajs project modules install, so a repository whose tests build in a clone gets them, and deletes the lock the bump replaced", () => {
    const dir = templateBump();
    const log = installAjs(
      dir,
      'mkdir -p antelope-lock/@antelopejs/dms@0.31.5 && echo "{}" > antelope-lock/@antelopejs/dms@0.31.5/package-lock.json',
    );

    const install = runStep(renovate, INSTALL, dir, { PROJECTS: ".\n" });
    assert.equal(install.status, 0, install.stderr);
    assert.equal(readText(log), "project modules install -p .\n");

    const prune = runStep(renovate, PRUNE, dir, { BASE_REF: "main" });
    assert.equal(prune.status, 0, prune.stderr);
    assert.equal(
      git(
        dir,
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        "antelope-lock",
      ),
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

  test("has work with projects even when no job uploaded a lock, and downloads artifacts only when one did", () => {
    const withProjects = runStep(renovate, RECORDED, templateBump(), {
      PROJECTS: ".",
    });
    assert.equal(withProjects.status, 0, withProjects.stderr);
    assert.equal(withProjects.outputs.work, "true");
    assert.equal(withProjects.outputs.artifacts, undefined);

    const without = runStep(renovate, RECORDED, templateBump(), {
      PROJECTS: "",
    });
    assert.equal(without.status, 0, without.stderr);
    assert.equal(without.outputs.work, undefined);
  });

  test("never marks a lock commit Checks-Passed when the job recorded the locks itself, since no check ran with them", () => {
    const start = renovate.indexOf(`- name: ${RUN}`);
    assert.notEqual(start, -1);
    assert.match(
      renovate.slice(start, start + 200),
      /if: steps\.recorded\.outputs\.work == 'true' && inputs\.projects == ''/,
    );
  });
});
