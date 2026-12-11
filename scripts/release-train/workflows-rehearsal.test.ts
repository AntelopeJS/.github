import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { isJsonObject, parseObject } from "./json.ts";
import type { Json, JsonObject } from "./json.ts";
import {
  afterBump,
  commitFiles,
  evaluate,
  fakeNpm,
  git,
  hermeticGit,
  interpolate,
  packageDirectory,
  packagePath,
  root,
  runStep,
  stepOf,
  text,
} from "./workflows-helpers.ts";
import type { Evaluated, StepResult } from "./workflows-helpers.ts";
import { ghOnly, recordingNpm, releaseIt } from "./workflows-release-it.ts";

const outputOf = (outputs: string, name: string): string =>
  new RegExp(`^${name}=(.*)$`, "m").exec(outputs)?.[1] ?? "";
const condition = (step: string): string =>
  /^ {8}if: (.*)$/m.exec(stepOf(text, step))?.[1] ?? "";
const objectOf = (value: Json | undefined): JsonObject => {
  assert.ok(isJsonObject(value), JSON.stringify(value));
  return value;
};

interface Outputs {
  app?: string;
  message?: string;
  version?: string;
}

function runs(step: string, mode: string, outputs: Outputs = {}): Evaluated {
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

const jobSteps = [
  "Configure release identity",
  "Write the README ranges script",
  "Write release notes",
  "Publish stable release",
  "Run the rehearsal commands on the bumped tree",
];
let checkouts = 0;

interface Checkout {
  runner: string;
  bare: string;
}

function pullRequest(files: Record<string, string>): Checkout {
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

const remote = (bare: string): string =>
  git(bare, "for-each-ref", "--format=%(refname) %(objectname)");

interface Rehearsal {
  mode: string;
  version: string;
  ran: string[];
  failed?: string;
  result?: StepResult;
  log: string;
}

function rehearse(runner: string, commands: string): Rehearsal {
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

const output = (rehearsal: Rehearsal): string =>
  `${rehearsal.failed}\n${rehearsal.result?.stdout}${rehearsal.result?.stderr}`;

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

describe("release-npm.yml in rehearsal mode", () => {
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
    const bin = join(root, "rehearsal-pnpm");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "pnpm"),
      '#!/bin/sh\necho "$@"\ngit config --local --get-all http.https://github.com/.extraheader || echo no credentials\n',
    );
    chmodSync(join(bin, "pnpm"), 0o755);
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

  test("a rehearsal of a pull request never shares the concurrency group of its preview, and the job runs for it without the preview label", () => {
    const attribute = (indent: number, name: string): string => {
      const prefix = `${" ".repeat(indent)}${name}: `;
      return (
        text
          .split("\n")
          .find((line) => line.startsWith(prefix))
          ?.slice(prefix.length) ?? ""
      );
    };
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
    assert.deepEqual(
      [gate(true, []), gate(false, []), gate(false, ["preview"])],
      [true, false, true],
    );
  });
});
