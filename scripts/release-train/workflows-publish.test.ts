import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  afterBump,
  commitFiles,
  git,
  hermeticGit,
  packageDirectory,
  repository,
  root,
  runs,
  runStep,
  text,
} from "./workflows-helpers.ts";
import { releaseIt, releaseStable } from "./workflows-release-it.ts";

/** Runs the stable release flow on a package with no tag, returning its bare remote, publish log path, and publish step result. */
function firstRelease(
  name: string,
  version: string,
  scripts: Record<string, string> = {},
) {
  const bare = join(root, `${name}.git`);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  const runner = join(root, `${name}-runner`);
  git(root, "clone", "--quiet", bare, runner);
  commitFiles(runner, "feat: first", {
    "package.json": `${JSON.stringify({ name: "@antelopejs/x", version, scripts }, null, 2)}\n`,
    ".release-it.json": JSON.stringify({
      git: { tagName: "v${version}" },
      github: { release: false },
    }),
  });
  git(runner, "push", "--quiet", "origin", "main");
  const log = join(root, `${name}.log`);
  const result = releaseStable({
    runner,
    version: version.replace(/-.*$/, ""),
    env: { NPM_PUBLISH_LOG: log },
    expectSuccess: false,
  });
  return { bare, log, result };
}

describe("release-npm.yml stable release", () => {
  for (const start of ["0.0.0", "0.0.1", "0.2.0-0"]) {
    test(`a package with no tag releases the core of its package.json version ${start} as its first release`, () => {
      const first = start.replace(/-.*$/, "");
      const { bare, result } = firstRelease(`release-first-${start}`, start);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(
        JSON.parse(git(bare, "show", `v${first}:package.json`)).version,
        first,
      );
    });
  }
  test("Publish stable release publishes nothing when a merge lands on the default branch while it packs", () => {
    const { bare, log, result } = firstRelease("release-overtaken", "0.2.0", {
      prepack:
        "git commit --quiet --allow-empty -m 'feat: merged' && git push --quiet origin HEAD:main && git reset --quiet --soft HEAD~1",
    });
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(log), false, "npm publish ran");
    assert.equal(git(bare, "tag"), "");
    assert.equal(git(bare, "log", "-1", "--format=%s", "main"), "feat: merged");
    assert.match(
      result.stdout + result.stderr,
      /main moved to [0-9a-f]{40} during the run.* Run the release train again\./,
    );
  });
  test("Publish stable release prints the stdout and stderr of a hook that fails", () => {
    const { directory } = repository(`release-failing-hook`, {
      "package.json": JSON.stringify({
        name: "@antelopejs/x",
        version: "0.4.2",
      }),
      "lint.sh":
        "echo 'src/index.ts:3:7 error x is unused'\necho 'ELIFECYCLE Command failed with exit code 1.' >&2\nexit 1\n",
    });
    mkdirSync(join(directory, "node_modules", ".bin"), { recursive: true });
    symlinkSync(
      releaseIt,
      join(directory, "node_modules", ".bin", "release-it"),
    );
    writeFileSync(
      join(root, "release-it.json"),
      JSON.stringify({
        hooks: { "before:init": "sh lint.sh" },
        npm: false,
        github: { release: false },
      }),
    );
    const published = runStep(text, "Publish stable release", directory, {
      ...hermeticGit,
      RELEASE_VERSION: "0.5.0",
      GITHUB_TOKEN: "token",
      GITHUB_REF_NAME: "main",
    });
    assert.notEqual(published.status, 0);
    const log = published.stdout + published.stderr;
    assert.ok(log.includes("src/index.ts:3:7 error x is unused"), log);
    assert.ok(log.includes("ELIFECYCLE Command failed with exit code 1."), log);
  });
});

describe("release-npm.yml hooks and builds", () => {
  test("the after:bump hooks change and stage nothing in a package without sync or a docs-version script", () => {
    const { directory } = repository("release-bare-hooks", {
      "package.json": JSON.stringify({
        name: "@antelopejs/x",
        version: "0.4.3",
      }),
    });
    assert.equal(
      runStep(text, "Write the README ranges script", directory).status,
      0,
    );
    for (const hook of afterBump(directory)) {
      const result = spawnSync("bash", ["-c", hook], {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, ...hermeticGit },
      });
      assert.equal(
        result.status,
        0,
        `${hook}\n${result.stdout}${result.stderr}`,
      );
    }
    assert.equal(git(directory, "status", "--porcelain"), "");
  });
  test("Build the interface packages builds each workspace interface package that has a build script, and only in a stable run or a rehearsal", () => {
    const { directory } = repository("release-interface-build", {
      "package.json": JSON.stringify({ name: "workspace", private: true }),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/interface-x/package.json": JSON.stringify({
        name: "@antelopejs/interface-x",
        version: "0.11.0",
        scripts: {
          build: "node -e \"require('fs').writeFileSync('built', '')\"",
        },
      }),
      "packages/interface-y/package.json": JSON.stringify({
        name: "@antelopejs/interface-y",
        version: "0.2.0",
      }),
      "packages/x/package.json": JSON.stringify({
        name: "@antelopejs/x",
        version: "0.12.1",
        scripts: { build: "exit 1" },
      }),
    });
    const built = runStep(text, "Build the interface packages", directory);
    assert.equal(built.status, 0, built.stdout + built.stderr);
    assert.ok(existsSync(join(directory, "packages", "interface-x", "built")));
    const single = packageDirectory("release-interface-build-single", {
      name: "@antelopejs/x",
      version: "0.12.1",
      scripts: { build: "exit 1" },
    });
    const none = runStep(text, "Build the interface packages", single);
    assert.equal(none.status, 0, none.stdout + none.stderr);
    assert.deepEqual(
      ["stable", "rehearsal", "repin", "preview", "pull-request"].map((mode) =>
        runs("Build the interface packages", mode),
      ),
      [true, true, false, false, false],
    );
  });
});
