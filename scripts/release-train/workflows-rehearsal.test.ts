import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  evaluate,
  fakeNpm,
  git,
  hermeticGit,
  packageDirectory,
  packagePath,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";
import type { Evaluated } from "./workflows-helpers.ts";
import { releaseIt } from "./workflows-release-it.ts";
import {
  condition,
  jobSteps,
  output,
  outputOf,
  pullRequest,
  rehearse,
  remote,
  runs,
} from "./helpers/rehearsal.ts";

describe("a release rehearsal of a pull request", () => {
  test("a package that lost release-it, as dms-mailing did, fails at Publish stable release, before anything runs on its tree", () => {
    const manifest = {
      name: "@antelopejs/x",
      version: "0.4.2",
      scripts: { sync: "node sync.mjs" },
    };
    const { runner, bare } = pullRequest({
      "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
    });
    const before = remote(bare);
    const rehearsal = rehearse(runner, 'echo ran > "$REHEARSAL_LOG"');
    assert.equal(rehearsal.failed, "Publish stable release", output(rehearsal));
    assert.match(output(rehearsal), /Command "release-it" not found/);
    assert.deepEqual(rehearsal.ran, [
      "Configure release identity",
      "Write the README ranges script",
      "Write release notes",
      "Publish stable release",
    ]);
    assert.equal(
      existsSync(`${rehearsal.log}-commands.log`),
      false,
      "the rehearsal commands never run on a tree whose release failed",
    );
    assert.equal(remote(bare), before);
    assert.equal(git(runner, "tag", "--points-at", "HEAD"), "v0.4.2");
  });

  test("the rehearsal commands see no repo-level git identity, so the tooling-configs git:identity check passes", () => {
    const manifest = {
      name: "@antelopejs/x",
      version: "0.4.2",
      scripts: { sync: "node sync.mjs" },
      devDependencies: { "release-it": "19.2.4" },
    };
    const { runner } = pullRequest({
      "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
      ".release-it.json": JSON.stringify({ git: { tagName: "v${version}" } }),
    });
    mkdirSync(join(runner, "node_modules", ".bin"), { recursive: true });
    symlinkSync(releaseIt, join(runner, "node_modules", ".bin", "release-it"));
    const rehearsal = rehearse(
      runner,
      `git config --local --get-regexp '^user\\.' > "$REHEARSAL_LOG" || echo none > "$REHEARSAL_LOG"`,
    );
    assert.equal(rehearsal.failed, undefined, output(rehearsal));
    assert.equal(readText(`${rehearsal.log}-commands.log`), "none\n");
  });

  test("a package with release-it is released on the runner alone: it bumps, runs its hooks, commits and tags locally, pushes nothing, and the rehearsal commands then run on the bumped tree", () => {
    const manifest = {
      name: "@antelopejs/x",
      version: "0.4.2",
      scripts: { sync: "node sync.mjs" },
      devDependencies: { "release-it": "19.2.4" },
    };
    const config = {
      git: { tagName: "v${version}" },
      github: { release: true },
      hooks: { "before:init": "sh hook.sh" },
    };
    const { runner, bare } = pullRequest({
      "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
      ".release-it.json": JSON.stringify(config),
    });
    mkdirSync(join(runner, "node_modules", ".bin"), { recursive: true });
    symlinkSync(releaseIt, join(runner, "node_modules", ".bin", "release-it"));
    const before = remote(bare);
    const rehearsal = rehearse(
      runner,
      `printf '%s\\n' "$(node -p "require('./package.json').version")" "$(cat synced.txt)" "$(git tag --points-at HEAD)" "$(pwd -P)" > "$REHEARSAL_LOG"`,
    );
    assert.equal(rehearsal.failed, undefined, output(rehearsal));
    assert.deepEqual(
      [rehearsal.mode, rehearsal.version],
      ["rehearsal", "0.4.3"],
    );
    assert.deepEqual(rehearsal.ran, jobSteps);
    assert.equal(
      readText(`${rehearsal.log}-commands.log`),
      `0.4.3\n0.4.3\nv0.4.3\n${git(runner, "rev-parse", "--show-toplevel")}\n`,
    );
    assert.equal(
      readText(`${rehearsal.log}-hooks.log`),
      "before:init\n",
      "the hook of the package ran, and git held no credentials while it did",
    );
    assert.equal(git(runner, "log", "-1", "--format=%s"), "Release 0.4.3");
    assert.equal(
      git(runner, "show", "HEAD:synced.txt"),
      "0.4.3",
      "the release commit holds what the after:bump hooks wrote",
    );
    assert.equal(git(runner, "status", "--porcelain"), "");
    assert.equal(
      remote(bare),
      before,
      "no commit, tag or branch reached the remote",
    );
    assert.equal(
      existsSync(`${rehearsal.log}-npm-publish.log`),
      false,
      "nothing was published",
    );
  });
});

describe("release-npm.yml rehearsal mode and version", () => {
  test("Resolve release mode turns a rehearsal on first, whatever the event", () => {
    const mode = (
      event: string,
      ref: string,
      env: Record<string, string> = {},
    ) =>
      runStep(text, "Resolve release mode", root, {
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: ref,
        DEFAULT_BRANCH: "main",
        RELEASE_VERSION: "",
        RELEASE_COMMIT: "",
        PULL_REQUEST: "",
        PREVIEW: "false",
        REHEARSAL: "true",
        ...env,
      });
    assert.equal(
      mode("pull_request", "refs/pull/12/merge", { PULL_REQUEST: "12" })
        .outputs,
      "mode=rehearsal\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", {
        RELEASE_VERSION: "0.5.0",
        RELEASE_COMMIT: "a".repeat(40),
      }).outputs,
      "mode=rehearsal\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", { PREVIEW: "true" }).outputs,
      "mode=rehearsal\n",
    );
    assert.equal(mode("push", "refs/heads/main").outputs, "mode=rehearsal\n");
    assert.equal(
      mode("pull_request", "refs/pull/12/merge", {
        PULL_REQUEST: "12",
        REHEARSAL: "false",
      }).outputs,
      "mode=pull-request\ntag=pr-12\n",
    );
  });

  test("Resolve release version gives the next patch of the latest version on npm, else the package.json version without its prerelease suffix, and checks nothing else", () => {
    const resolve = (cwd: string, env: Record<string, string>) =>
      runStep(text, "Resolve release version", cwd, {
        PATH: `${fakeNpm}:${process.env.PATH ?? ""}`,
        MODE: "rehearsal",
        FAKE_LATEST: "",
        FAKE_PUBLISHED: "",
        FAKE_STABLE_HEAD: "",
        RELEASE_VERSION: "",
        ...hermeticGit,
        ...env,
      });
    assert.equal(
      resolve(packagePath, { FAKE_LATEST: "0.4.2" }).outputs,
      "version=0.4.3\n",
    );
    assert.equal(
      resolve(packagePath, { FAKE_LATEST: "1.8.6" }).outputs,
      "version=1.8.7\n",
    );
    assert.equal(resolve(packagePath, {}).outputs, "version=0.4.2\n");
    assert.equal(
      resolve(
        packageDirectory("rehearsal-first", {
          name: "@antelopejs/x",
          version: "0.2.0-0",
        }),
        {},
      ).outputs,
      "version=0.2.0\n",
    );
    assert.equal(
      resolve(packagePath, { FAKE_LATEST: "0.0.0-placeholder.0" }).outputs,
      "version=0.4.2\n",
      "a prerelease that only holds the name on npm is no release",
    );
    const held = resolve(packagePath, {
      FAKE_LATEST: "0.4.2",
      FAKE_PUBLISHED: "0.4.3",
      FAKE_STABLE_HEAD: "0".repeat(40),
      RELEASE_VERSION: "0.9.0",
    });
    assert.deepEqual(
      [held.status, held.outputs, held.stdout],
      [0, "version=0.4.3\n", ""],
      "a version npm holds, or one a dispatch names, changes nothing",
    );
  });
});

describe("release-npm.yml rehearsal steps", () => {
  test("a rehearsal runs the steps a stable release runs on the tree, and none of those that move dependencies, write, publish or comment", () => {
    const stable = [
      "Build the interface packages",
      "Configure release identity",
      "Write the README ranges script",
      "Write release notes",
      "Publish stable release",
    ];
    const others = [
      "Check the planned commit",
      "Apply dependency ranges",
      "Create the release token",
      "Lock each project outside the install workspace whose manifest moved to the stable range",
      "Record the module lock of each project whose antelope.config.ts or antelope.test.ts pin moved",
      "Stage stable dependencies",
      "Push the stable ranges",
      "Publish preview",
      "Install pkg.pr.new",
      "Publish to pkg.pr.new",
    ];
    const credentials = (mode: string): string =>
      outputOf(
        runStep(text, "Validate release credentials", root, {
          MODE: mode,
          REGISTRY: "public",
          RELEASE_APP_ID: "1",
          RELEASE_APP_PRIVATE_KEY: "key",
          NPM_ANTELOPE_TOKEN: "",
        }).outputs,
        "app",
      );
    assert.equal(
      credentials("rehearsal"),
      "",
      "a rehearsal asks for no app token",
    );
    assert.equal(credentials("stable"), "true");
    const ran = (mode: string, steps: string[]) =>
      steps.filter(
        (step) => runs(step, mode, { app: credentials(mode) }) === true,
      );
    assert.deepEqual(ran("rehearsal", [...stable, ...others]), stable);
    assert.deepEqual(ran("stable", stable), stable);
    const command = (mode: string, given: string): Evaluated =>
      evaluate(condition("Run the rehearsal commands on the bumped tree"), {
        steps: { mode: { outputs: { mode } } },
        inputs: { "rehearsal-commands": given },
      });
    assert.deepEqual(
      [
        command("rehearsal", "pnpm run checks"),
        command("rehearsal", ""),
        command("stable", "pnpm run checks"),
      ],
      [true, false, false],
    );
  });
});
