import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import type { JsonObject } from "../ci-metrics/json.ts";
import {
  afterBump,
  attribute,
  commitFiles,
  evaluate,
  git,
  hermeticGit,
  interpolate,
  packageDirectory,
  packagePath,
  parseObject,
  root,
  runStep,
  stubs,
  text,
} from "./workflows-helpers.ts";
import type { Evaluated } from "./workflows-helpers.ts";
import { ghOnly } from "./workflows-release-it.ts";
import { objectOf } from "./helpers/rehearsal.ts";

describe("release-npm.yml rehearsal notes and release-it", () => {
  test("Write release notes writes the stable config but for a release that stays on the runner, and reads no pull request", () => {
    const directory = packageDirectory("rehearsal-notes", {
      name: "@antelopejs/x",
      version: "0.4.2",
    });
    git(directory, "init", "--quiet");
    const config = {
      git: { tagName: "v${version}", commitMessage: "chore: ${version}" },
      github: { release: true },
      hooks: { "before:init": "echo init" },
    };
    commitFiles(directory, "feat: first", {
      "package.json": readText(join(directory, "package.json")),
      ".release-it.json": JSON.stringify(config),
    });
    const written = (mode: string, gh: Record<string, string>): JsonObject => {
      const env = {
        ...hermeticGit,
        PATH: `${ghOnly}:${process.env.PATH ?? ""}`,
        MODE: mode,
        RELEASE_VERSION: "0.4.3",
        GITHUB_REPOSITORY: "AntelopeJS/x",
        DEFAULT_BRANCH: "main",
        WORKSPACE_DIRECTORY: ".",
        FAKE_PULLS: "[]",
        ...gh,
      };
      const result = runStep(text, "Write release notes", directory, env);
      assert.equal(result.status, 0, result.stderr);
      return parseObject(readText(join(root, "release-it.json")));
    };
    const stable = written("stable", {});
    const rehearsal = written("rehearsal", { FAKE_GH_DOWN: "1" });
    const { "before:npm:release": publishing, ...hooks } = objectOf(
      stable.hooks,
    );
    assert.deepEqual(
      publishing,
      [`bash '${join(root, "publish.sh")}' latest`],
      "a stable run publishes from a hook",
    );
    assert.deepEqual(hooks["after:bump"], afterBump(directory));
    assert.deepEqual(rehearsal, {
      ...stable,
      git: {
        ...objectOf(stable.git),
        push: false,
        requireUpstream: false,
        requireCommits: false,
        requireBranch: false,
      },
      github: { ...objectOf(stable.github), release: false },
      hooks,
    });
  });

  test("Publish stable release runs release-it without a required branch, since a pull request checks out a detached head, and sets no git credentials, and keeps every other flag", () => {
    const bin = stubs("rehearsal-pnpm", {
      pnpm: '#!/bin/sh\necho "$@"\ngit config --local --get-all http.https://github.com/.extraheader || echo no credentials\n',
    });
    const publish = (mode: string, token: string) =>
      runStep(text, "Publish stable release", packagePath, {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        MODE: mode,
        RELEASE_VERSION: "0.5.0",
        GITHUB_TOKEN: token,
        GITHUB_REF_NAME: "12/merge",
        ...hermeticGit,
      });
    const flags = `--config ${join(root, "release-it.json")} --ci --verbose`;
    const rest = "--git.tagExclude=*.*.*-* --increment=0.5.0";
    const rehearsal = publish("rehearsal", "");
    assert.deepEqual(
      [rehearsal.status, rehearsal.stdout],
      [0, `exec release-it ${flags} ${rest}\nno credentials\n`],
      rehearsal.stderr,
    );
    const stable = publish("stable", "token");
    assert.equal(stable.status, 0, stable.stderr);
    assert.match(
      stable.stdout,
      new RegExp(
        `^exec release-it ${flags.replaceAll(".", "\\.")} --git\\.requireBranch=12/merge ${rest.replaceAll(".", "\\.").replaceAll("*", "\\*")}\\nAUTHORIZATION: basic \\S+\\n$`,
      ),
    );
  });
});

describe("release-npm.yml rehearsal concurrency", () => {
  test("a rehearsal of a pull request never shares the concurrency group of its preview, and the job runs for it without the preview label", () => {
    const group = (rehearsal?: boolean): string =>
      interpolate(attribute(6, "group"), {
        github: {
          repository: "AntelopeJS/x",
          event_name: "pull_request",
          event: { pull_request: { number: 12 } },
        },
        inputs: {
          "package-directory": "packages/x",
          preview: false,
          rehearsal,
        },
      });
    assert.equal(
      group(),
      "npm-release-AntelopeJS/x-pull_request-12-packages/x-false",
    );
    assert.equal(group(false), group());
    assert.equal(group(true), `${group()}-rehearsal`);
    const job = attribute(4, "if");
    const gate = (rehearsal: boolean, labels: string[]): Evaluated =>
      evaluate(job, {
        inputs: { rehearsal },
        github: {
          event_name: "pull_request",
          event: {
            action: "synchronize",
            pull_request: { labels },
            repository: { default_branch: "main" },
          },
        },
      });
    assert.equal(gate(true, []), true);
  });
});
