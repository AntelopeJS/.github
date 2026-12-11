import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { workspaceRemote } from "./helpers/publish-workspace.ts";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { parseObject } from "./json.ts";
import {
  git,
  hermeticGit,
  repository,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";
import { ghOnly, recordingNpm, releaseIt } from "./workflows-release-it.ts";
import { publishPreview } from "./helpers/publish-preview.ts";

describe("release-npm.yml stable workspace release", () => {
  test("a stable run of a workspace package publishes it packed after release-it's bump, with each sibling's released range, and commits what sync and the docs-version write change", () => {
    const { bare, manifest } = workspaceRemote();
    const runner = join(root, `release-workspace-runner`);
    git(root, "clone", "--quiet", bare, runner);
    const planned = git(runner, "rev-parse", "HEAD");
    const installed = spawnSync(
      "pnpm",
      ["install", "--offline", "--no-frozen-lockfile", "--silent"],
      { cwd: runner, encoding: "utf8" },
    );
    assert.equal(installed.status, 0, installed.stderr);
    const x = join(runner, "packages", "x");
    mkdirSync(join(x, "node_modules", ".bin"), { recursive: true });
    symlinkSync(releaseIt, join(x, "node_modules", ".bin", "release-it"));
    const log = join(root, `release-workspace-publish.log`);
    const env = {
      ...hermeticGit,
      PATH: `${recordingNpm}:${ghOnly}:${process.env.PATH ?? ""}`,
      NPM_PUBLISH_LOG: log,
      RELEASE_VERSION: "0.13.0",
    };
    for (const [step, cwd, extra] of [
      ["Configure release identity", runner, {}],
      ["Apply dependency ranges", x, {}],
      ["Write the publish script", x, {}],
      ["Write the README ranges script", x, {}],
      [
        "Write release notes",
        x,
        {
          FAKE_PULLS: "[]",
          GITHUB_REPOSITORY: "AntelopeJS/x",
          DEFAULT_BRANCH: "main",
        },
      ],
      [
        "Publish stable release",
        x,
        { GITHUB_TOKEN: "token", GITHUB_REF_NAME: "main" },
      ],
    ] as const) {
      const result = runStep(text, step, cwd, { ...env, ...extra });
      assert.equal(
        result.status,
        0,
        `${step}\n${result.stdout}${result.stderr}`,
      );
    }
    const [directory = "", ...args] = readText(log).trimEnd().split("\n");
    const tarball =
      args.find((arg) => arg.endsWith(".tgz")) ??
      join(directory, "package.json");
    const published = tarball.endsWith(".tgz")
      ? spawnSync("tar", ["-xOzf", tarball, "package/package.json"], {
          encoding: "utf8",
        }).stdout
      : readText(tarball);
    assert.deepEqual(
      {
        manifest: parseObject(published),
        args: args.filter((arg) => arg !== tarball),
      },
      {
        manifest: {
          ...manifest,
          version: "0.13.0",
          dependencies: { "@antelopejs/interface-x": "^0.11.0" },
          peerDependencies: { "@antelopejs/interface-x": "0.11.0" },
          gitHead: planned,
        },
        args: ["publish", "--tag", "latest"],
      },
    );
    assert.deepEqual(
      JSON.parse(git(bare, "show", "v0.13.0:packages/x/package.json")),
      { ...manifest, version: "0.13.0" },
    );
    assert.deepEqual(
      [
        git(bare, "show", "v0.13.0:synced.txt"),
        git(bare, "show", "v0.13.0:docs/x.md"),
      ],
      ["0.13.0", "^0.13.0"],
    );
    assert.equal(git(runner, "status", "--porcelain"), "");
  });
});

describe("release-npm.yml preview refusals", () => {
  test("Publish preview refuses a package that would ship a spec resolving only inside its repository", () => {
    const local = [
      "file:../interface-database",
      "link:../interface-database",
      "github:AntelopeJS/interface-database#next",
      "git+https://github.com/AntelopeJS/interface-database.git",
      "https://github.com/AntelopeJS/interface-database.git",
      "https://github.com/AntelopeJS/interface-database",
      "git@github.com:AntelopeJS/interface-database.git",
      "ssh://git@github.com/AntelopeJS/interface-database.git",
      "AntelopeJS/interface-database",
      "../interface-database",
      "interface-database.tgz",
      "portal:../interface-database",
    ];
    const { directory } = repository(`release-unpublishable`, {
      "package.json": JSON.stringify({
        name: "@antelopejs/x",
        version: "1.0.0",
        dependencies: {
          ...Object.fromEntries(
            local.map((spec, index) => [`@antelopejs/d${index}`, spec]),
          ),
          "@antelopejs/r": "^1.0.0",
          "@antelopejs/a": "npm:@antelopejs/x@>=1 <2",
          "@antelopejs/l": "latest",
          "@antelopejs/t": "https://example.com/t.tgz",
        },
        peerDependencies: { "@antelopejs/p": "file:../p" },
        optionalDependencies: { "@antelopejs/o": "link:../o" },
        devDependencies: { "@antelopejs/dev": "file:../dev" },
      }),
    });
    const refused = publishPreview(text, directory, "1.0.1-next.1.gabc1234");
    assert.deepEqual([refused.status, refused.publication], [1, null]);
    assert.equal(
      refused.stderr,
      [
        "@antelopejs/x@1.0.1-next.1.gabc1234 would ship specs that resolve only inside its repository:",
        ...local.map(
          (spec, index) => `dependencies @antelopejs/d${index} ${spec}`,
        ),
        "peerDependencies @antelopejs/p file:../p",
        "optionalDependencies @antelopejs/o link:../o",
        "",
      ].join("\n"),
    );
  });
});
