import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { JsonObject } from "./json.ts";
import { readText } from "./helpers/read.ts";
import { nonRegistrySpecs, registrySpecs } from "./registry-specs.ts";
import { checkout, commitFiles, firstCommit, git, head, hermeticGit, packageDirectory, repository, root, runStep, text } from "./workflows-helpers.ts";

/** The inputs of the Resolve release mode step that a case can change. */
interface ModeInputs {
  version: string;
  commit: string;
  pullRequest: string;
  preview: string;
}

function lockfile(spec: string, version: string, name = "@antelopejs/interface-database"): string {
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

describe("release-npm.yml", () => {
  test("Apply dependency ranges refuses every runtime preview or non-registry spec but a workspace: one, and warns on a devDependency preview", () => {
    const pinned = packageDirectory(`release-pinned`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/a": "0.5.0-next.12.g3f9a2c1", "@antelopejs/b": ">=1.0.0 <1.1.0" },
      optionalDependencies: { "@antelopejs/d": "1.0.1-next.3.gabc1234" },
      devDependencies: { "@antelopejs/c": "^2.0.0-beta.1" },
    });
    const refused = runStep(text, "Apply dependency ranges", pinned);
    assert.equal(refused.status, 1);
    assert.equal(
      refused.stderr,
      "A stable release depends only on stable registry version ranges. Give each preview a stable range in dependency-ranges, and replace each other spec:\n" +
        "dependencies @antelopejs/a 0.5.0-next.12.g3f9a2c1\noptionalDependencies @antelopejs/d 1.0.1-next.3.gabc1234\n",
    );
    const unpacked = nonRegistrySpecs.filter((spec) => !spec.startsWith("workspace:"));
    const local = packageDirectory(`release-local`, {
      name: "@antelopejs/x",
      dependencies: { ...Object.fromEntries(unpacked.map((spec, index) => [`@antelopejs/d${index}`, spec])), "@antelopejs/w": "workspace:^" },
      peerDependencies: { "@antelopejs/p": "file:../p" },
      optionalDependencies: { "@antelopejs/o": "link:../o" },
      devDependencies: { "@antelopejs/dev": "file:../dev" },
    });
    const unpublishable = runStep(text, "Apply dependency ranges", local);
    assert.equal(unpublishable.status, 1);
    assert.deepEqual(unpublishable.stderr.trim().split("\n").slice(1), [
      ...unpacked.map((spec, index) => `dependencies @antelopejs/d${index} ${spec}`),
      "peerDependencies @antelopejs/p file:../p",
      "optionalDependencies @antelopejs/o link:../o",
    ]);
    const ranges = packageDirectory(`release-registry`, {
      name: "@antelopejs/x",
      dependencies: Object.fromEntries(registrySpecs.filter((spec) => !/\d-/.test(spec)).map((spec, index) => [`@antelopejs/r${index}`, spec])),
    });
    assert.equal(runStep(text, "Apply dependency ranges", ranges).status, 0);
    const dev = packageDirectory(`release-dev`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/b": "~1.8.6" },
      devDependencies: { "@antelopejs/c": "^2.0.0-beta.1" },
    });
    const warned = runStep(text, "Apply dependency ranges", dev);
    assert.deepEqual([warned.status, warned.stdout], [0, "::warning::This run keeps the devDependency preview @antelopejs/c ^2.0.0-beta.1.\n"]);
    const clean = packageDirectory(`release-clean`, { name: "@antelopejs/x", dependencies: { "@antelopejs/b": "~1.8.6" } });
    const passed = runStep(text, "Apply dependency ranges", clean);
    assert.deepEqual([passed.status, passed.stdout], [0, ""]);
  });

  test("Apply dependency ranges refuses a runtime spec on a released workspace sibling that is not workspace:, but not in a repin", () => {
    const manifest = (name: string, fields: JsonObject = {}) => `${JSON.stringify({ name, version: "0.1.0", ...fields })}\n`;
    const own = {
      dependencies: { "@antelopejs/interface-x": ">=0.7.0 <0.8.0", "@antelopejs/interface-y": "workspace:^", "@antelopejs/fixture": "^1.0.0", "@antelopejs/b": "~1.8.6" },
      peerDependencies: { "@antelopejs/interface-y": "^0.4.0" },
      optionalDependencies: { "@antelopejs/interface-x": "0.7.1-next.1.gabc1234" },
      devDependencies: { "@antelopejs/interface-y": "^0.4.0", "@antelopejs/c": "0.2.0-next.1.gabc1234" },
    };
    const { directory } = repository("release-literal-siblings", {
      "package.json": JSON.stringify({ name: "workspace", private: true }),
      "packages/interface-x/package.json": manifest("@antelopejs/interface-x"),
      "packages/interface-x/.release-it.json": "{}\n",
      "packages/interface-y/package.json": manifest("@antelopejs/interface-y"),
      "packages/interface-y/.release-it.json": "{}\n",
      "packages/x/test/fixture/package.json": manifest("@antelopejs/fixture"),
      "packages/x/package.json": manifest("@antelopejs/x", own),
      "packages/x/.release-it.json": "{}\n",
    });
    const x = join(directory, "packages", "x");
    const refused = runStep(text, "Apply dependency ranges", x, { ...hermeticGit, MODE: "stable", DEPENDENCY_RANGES: '{"@antelopejs/interface-x":">=0.7.1 <0.8.0"}' });
    assert.deepEqual([refused.status, refused.stderr], [
      1,
      "A stable release names each workspace sibling as workspace:^, which pnpm pack turns into the range of the version it releases. Replace each literal range with workspace:^:\n" +
        "dependencies @antelopejs/interface-x >=0.7.0 <0.8.0\npeerDependencies @antelopejs/interface-y ^0.4.0\noptionalDependencies @antelopejs/interface-x 0.7.1-next.1.gabc1234\n",
    ]);
    const repinned = runStep(text, "Apply dependency ranges", x, { ...hermeticGit, MODE: "repin", DEPENDENCY_RANGES: '{"@antelopejs/c":">=0.2.0 <0.3.0"}' });
    assert.doesNotMatch(repinned.stderr, /workspace sibling/);
    git(directory, "checkout", "--quiet", "--", ".");
    commitFiles(directory, "fix(x): name the siblings as workspace:^", {
      "packages/x/package.json": manifest("@antelopejs/x", {
        ...own,
        dependencies: { ...own.dependencies, "@antelopejs/interface-x": "workspace:^" },
        peerDependencies: { "@antelopejs/interface-y": "workspace:^" },
        optionalDependencies: {},
      }),
    });
    const passed = runStep(text, "Apply dependency ranges", x, { ...hermeticGit, MODE: "stable" });
    assert.deepEqual([passed.status, passed.stderr], [0, ""]);
  });
});

describe("release-npm.yml", () => {
  test("Apply dependency ranges rewrites only the preview specs of a name and names the commit", () => {
    const directory = packageDirectory(`release-ranges`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234" },
      peerDependencies: { "@antelopejs/core": ">=0.5.1 <0.6.0" },
      devDependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234", "@antelopejs/db": "0.5.0-next.2.gabc1234" },
    });
    const ranges = JSON.stringify({ "@antelopejs/core": ">=0.6.0 <0.7.0", "@antelopejs/db": ">=0.5.0 <0.6.0" });
    const applied = runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: ranges });
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(applied.outputs, "message=fix(deps): depend on the stable @antelopejs/core and @antelopejs/db\n");
    assert.deepEqual(JSON.parse(readText(join(directory, "package.json"))), {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": ">=0.6.0 <0.7.0" },
      peerDependencies: { "@antelopejs/core": ">=0.5.1 <0.6.0" },
      devDependencies: { "@antelopejs/core": ">=0.6.0 <0.7.0", "@antelopejs/db": ">=0.5.0 <0.6.0" },
    });
    assert.equal(runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: "{}" }).outputs, "");
    const stable = runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: '{"@antelopejs/core":">=0.7.0 <0.8.0"}' });
    assert.equal(stable.status, 1);
    assert.match(stable.stderr, /pins to a preview: @antelopejs\/core$/m);
    const absent = runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: '{"@antelopejs/nope":"~1.0.0"}' });
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /pins to a preview: @antelopejs\/nope$/m);
    for (const range of ["file:../x", "github:AntelopeJS/x#next", "0.7.0-next.1.gabc1234", "latest", `${Array.from({ length: 40 }, () => "1").join("      ")}!`]) {
      const invalid = runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/core": range }) });
      assert.deepEqual([invalid.status, invalid.stderr], [1, `dependency-ranges must map each name to a stable version range:\n@antelopejs/core ${range}\n`]);
    }
  });

  test("Apply dependency ranges keeps the indentation and the final newline of the manifest it rewrites", () => {
    const original = { name: "@antelopejs/x", dependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234", "left-pad": "^1.3.0" } };
    const ranges = JSON.stringify({ "@antelopejs/core": ">=0.6.0 <0.7.0" });
    const stable = { name: "@antelopejs/x", dependencies: { "@antelopejs/core": ">=0.6.0 <0.7.0", "left-pad": "^1.3.0" } };
    for (const [label, indent, end] of [["tab", "\t", "\n"], ["4 spaces", "    ", "\n"], ["tab without a final newline", "\t", ""], ["2 spaces", "  ", "\n"]] as const) {
      const directory = packageDirectory(`release-indent-${label.replaceAll(" ", "-")}`, original);
      writeFileSync(join(directory, "package.json"), `${JSON.stringify(original, null, indent)}${end}`);
      const applied = runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: ranges });
      assert.equal(applied.status, 0, applied.stderr);
      assert.equal(readText(join(directory, "package.json")), `${JSON.stringify(stable, null, indent)}${end}`, label);
    }
  });

  test("Apply dependency ranges refuses the release while a runtime preview remains after it rewrote another, and names the remaining one", () => {
    const directory = packageDirectory(`release-remaining`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234", "@antelopejs/db": "0.5.0-next.2.gabc1234" },
    });
    const refused = runStep(text, "Apply dependency ranges", directory, { MODE: "stable", DEPENDENCY_RANGES: '{"@antelopejs/core":">=0.6.0 <0.7.0"}' });
    assert.deepEqual(
      [refused.status, refused.stderr],
      [
        1,
        "A stable release depends only on stable registry version ranges. Give each preview a stable range in dependency-ranges, and replace each other spec:\n" +
          "dependencies @antelopejs/db 0.5.0-next.2.gabc1234\n",
      ],
    );
  });

  test("Resolve release mode previews a dispatch with preview of the default branch or a work/* branch, previews a pull request, releases a dispatch on the default branch, and refuses any other event", () => {
    const mode = (event: string, ref: string, inputs: Partial<ModeInputs> = {}) => {
      const { version = "", commit = head, pullRequest = "", preview = "false" } = inputs;
      return runStep(text, "Resolve release mode", root, {
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: ref,
        DEFAULT_BRANCH: "main",
        RELEASE_VERSION: version,
        RELEASE_COMMIT: commit,
        PULL_REQUEST: pullRequest,
        PREVIEW: preview,
      });
    };
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { commit: "", preview: "true" }).outputs, "mode=preview\ntag=next\n");
    assert.equal(mode("workflow_dispatch", "refs/heads/work/ant-12-cache", { commit: "", preview: "true" }).outputs, "mode=preview\ntag=next\n");
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0", preview: "true" }).outputs, "mode=preview\ntag=next\n");
    assert.equal(mode("workflow_dispatch", "refs/heads/next", { commit: "", preview: "true" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/feat/work/x", { commit: "", preview: "true" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/tags/v1.0.0", { commit: "", preview: "true" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0" }).outputs, "mode=stable\n");
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0", commit: "" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0", commit: head.slice(0, 7) }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/main").outputs, "mode=repin\n");
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { commit: "" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0-next.1" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/next", { version: "0.5.0" }).status, 1);
    assert.equal(mode("workflow_dispatch", "refs/heads/work/x", { version: "0.5.0" }).status, 1);
    assert.deepEqual(mode("pull_request", "refs/pull/12/merge", { commit: "", pullRequest: "12" }).outputs, "mode=pull-request\ntag=pr-12\n");
    assert.equal(mode("pull_request_target", "refs/heads/main", { commit: "", pullRequest: "12" }).status, 1);
    const pushed = mode("push", "refs/heads/main", { commit: "", preview: "" });
    assert.deepEqual(
      [pushed.status, pushed.outputs, pushed.stderr],
      [
        1,
        "",
        "A workflow_dispatch with preview of main or a work/* branch publishes a preview, a pull_request with the preview label publishes a pull request preview, and a workflow_dispatch of main without preview publishes a stable release. A push of refs/heads/main publishes nothing.\n",
      ],
    );
  });

  test("Check the planned commit refuses a branch that moved since the plan", () => {
    const check = (commit: string) =>
      runStep(text, "Check the planned commit", checkout, { RELEASE_COMMIT: commit, GITHUB_REF_NAME: "main" });
    assert.equal(check(head).status, 0);
    const moved = check(firstCommit);
    assert.equal(moved.status, 1);
    assert.equal(
      moved.stderr,
      `main moved since the plan: HEAD is ${head}, the plan released ${firstCommit}. Run the release train again.\n`,
    );
  });
});

describe("release-npm.yml", () => {
  test("a repin run commits the devDependency ranges to the default branch, and refuses a runtime pin or no range", () => {
    const preview = "0.4.3-next.117.g3645dff";
    const manifest = (spec: string) => `${JSON.stringify({ name: "@antelopejs/m", version: "1.8.6", devDependencies: { "@antelopejs/interface-database": spec } }, null, 2)}\n`;
    const bare = join(root, "repin-origin.git");
    const seed = join(root, "repin-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the interface preview", { "package.json": manifest(preview), "pnpm-lock.yaml": lockfile(preview, preview) });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-runner");
    git(root, "clone", "--quiet", bare, runner);
    const env = { ...hermeticGit, RUNNER_TEMP: join(root, "repin-temp"), GITHUB_TOKEN: "token" };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(runStep(text, "Configure release identity", runner, env).status, 0);
    const ranges = runStep(text, "Apply dependency ranges", runner, { ...env, MODE: "repin", DEPENDENCY_RANGES: '{"@antelopejs/interface-database":">=0.5.0 <0.6.0"}' });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    assert.equal(message, "fix(deps): depend on the stable @antelopejs/interface-database");
    writeFileSync(join(runner, "pnpm-lock.yaml"), lockfile(">=0.5.0 <0.6.0", "0.5.0"));
    assert.equal(runStep(text, "Stage stable dependencies", runner, { ...env, LOCKFILE: "pnpm-lock.yaml" }).status, 0);
    const pushed = runStep(text, "Push the stable ranges", runner, { ...env, MESSAGE: message, GITHUB_REF_NAME: "main" });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.equal(git(bare, "log", "-1", "--format=%s", "main"), message);
    assert.equal(`${git(bare, "show", "main:package.json")}\n`, manifest(">=0.5.0 <0.6.0"));
    assert.deepEqual(git(bare, "branch", "--list"), "* main");
    assert.deepEqual(git(bare, "tag", "--list"), "");

    const runtime = packageDirectory(`release-repin-runtime`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234" },
      devDependencies: { "@antelopejs/db": "0.5.0-next.2.gabc1234" },
    });
    const refused = runStep(text, "Apply dependency ranges", runtime, { MODE: "repin", DEPENDENCY_RANGES: '{"@antelopejs/core":">=0.6.0 <0.7.0","@antelopejs/db":">=0.5.0 <0.6.0"}' });
    assert.deepEqual([refused.status, refused.outputs], [1, ""]);
    assert.match(refused.stderr, /a runtime pin needs a release: @antelopejs\/core$/m);
    const empty = runStep(text, "Apply dependency ranges", runtime, { MODE: "repin", DEPENDENCY_RANGES: "{}" });
    assert.deepEqual([empty.status, empty.outputs], [1, ""]);
  });

  test("a repin run moves the preview pin of every package.json of the repository to the stable range, workspace or not", () => {
    const preview = "0.9.0-next.4.g1a2b3c4";
    const range = ">=0.9.0 <0.10.0";
    const manifest = (name: string, fields: JsonObject) => `${JSON.stringify({ name, version: "1.0.0", ...fields }, null, 2)}\n`;
    const manifests = (spec: string) => ({
      "packages/automation/package.json": manifest("@antelopejs/automation", { devDependencies: { "@antelopejs/frontend": spec } }),
      "packages/automation/frontend-vue/package.json": manifest("frontend-vue", { dependencies: { "@antelopejs/frontend": spec } }),
      "packages/automation/playground/package.json": manifest("playground", { devDependencies: { "@antelopejs/frontend": spec, "@antelopejs/other": "1.0.0-next.1.gabc1234" } }),
    });
    const kept = {
      "package.json": manifest("workspace", { devDependencies: { "@antelopejs/frontend": "^0.8.0" } }),
      "packages/interface/package.json": manifest("@antelopejs/interface", { dependencies: { "@antelopejs/other": "1.0.0-next.1.gabc1234" } }),
      "packages/automation/test/malformed/package.json": '{ "devDependencies": { "@antelopejs/frontend": "0.9.0-next.4.g1a2b3c4"\n',
      "packages/automation/test/null/package.json": "null\n",
    };
    const bare = join(root, "repin-all-origin.git");
    const seed = join(root, "repin-all-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the frontend preview", { ...kept, ...manifests(preview), "pnpm-lock.yaml": `${preview}\n` });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-all-runner");
    git(root, "clone", "--quiet", bare, runner);
    const env = { ...hermeticGit, RUNNER_TEMP: join(root, "repin-all-temp"), GITHUB_TOKEN: "token" };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(runStep(text, "Configure release identity", runner, env).status, 0);
    const ranges = runStep(text, "Apply dependency ranges", join(runner, "packages", "automation"), { ...env, MODE: "repin", DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/frontend": range }) });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    writeFileSync(join(runner, "pnpm-lock.yaml"), `${range}\n`);
    assert.equal(runStep(text, "Stage stable dependencies", runner, { ...env, LOCKFILE: "pnpm-lock.yaml" }).status, 0);
    assert.equal(runStep(text, "Push the stable ranges", runner, { ...env, MESSAGE: message, GITHUB_REF_NAME: "main" }).status, 0);
    const committed = git(bare, "show", "--format=", "--name-only", "main").split("\n").sort();
    assert.deepEqual(committed, [...Object.keys(manifests(range)), "pnpm-lock.yaml"].sort());
    for (const [file, content] of Object.entries({ ...kept, ...manifests(range) })) {
      assert.equal(`${git(bare, "show", `main:${file}`)}\n`, content, file);
    }
  });

  test("a repin run refreshes and commits the lockfile of a project outside the install workspace", () => {
    const preview = "0.9.0-next.4.g1a2b3c4";
    const range = ">=0.9.0 <0.10.0";
    const manifest = (name: string, spec: string) => `${JSON.stringify({ name, version: "1.0.0", devDependencies: { "@antelopejs/frontend": spec } }, null, 2)}\n`;
    const outer = "packages/automation/playground";
    const bare = join(root, "repin-outer-origin.git");
    const seed = join(root, "repin-outer-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the frontend preview", {
      "package.json": manifest("workspace", preview),
      "pnpm-lock.yaml": `${preview}\n`,
      [`${outer}/package.json`]: manifest("playground", preview),
      [`${outer}/pnpm-lock.yaml`]: `${preview}\n`,
      "packages/other/pnpm-lock.yaml": "other\n",
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-outer-runner");
    git(root, "clone", "--quiet", bare, runner);
    const bin = join(root, "repin-outer-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\ncd "$2"\necho "$PWD" >> '${join(root, "repin-outer-calls")}'\necho "$*" >> '${join(root, "repin-outer-args")}'\nprintf '${range}\\n' > pnpm-lock.yaml\n`);
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = { ...hermeticGit, RUNNER_TEMP: join(root, "repin-outer-temp"), GITHUB_TOKEN: "token", PATH: `${bin}:${process.env.PATH ?? ""}` };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(runStep(text, "Configure release identity", runner, env).status, 0);
    const ranges = runStep(text, "Apply dependency ranges", runner, { ...env, MODE: "repin", DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/frontend": range }) });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    writeFileSync(join(runner, "pnpm-lock.yaml"), `${range}\n`);
    const locked = runStep(text, "Lock each project outside the install workspace whose manifest moved to the stable range", runner, { ...env, INSTALL_DIRECTORY: "." });
    assert.equal(locked.status, 0, locked.stderr);
    assert.deepEqual(readText(join(root, "repin-outer-calls")).trim().split("\n"), [realpathSync(join(runner, outer))]);
    const flags = readText(join(root, "repin-outer-args")).trim().split(" ");
    assert.ok(flags.includes("--reporter=append-only"), "the lock step keeps pnpm's errors in the log");
    assert.ok(!flags.includes("--reporter=silent"));
    assert.equal(runStep(text, "Stage stable dependencies", runner, { ...env, LOCKFILE: "pnpm-lock.yaml" }).status, 0);
    assert.equal(runStep(text, "Push the stable ranges", runner, { ...env, MESSAGE: message, GITHUB_REF_NAME: "main" }).status, 0);
    assert.equal(`${git(bare, "show", `main:${outer}/pnpm-lock.yaml`)}\n`, `${range}\n`);
    assert.equal(`${git(bare, "show", "main:packages/other/pnpm-lock.yaml")}\n`, "other\n");
  });
});

describe("release-npm.yml", () => {
  test("a repin run moves the preview pin of package.json, each antelope.config.ts and the lockfile to the stable range", () => {
    const range = ">=1.9.0 <1.10.0";
    const manifest = (spec: string) => `${JSON.stringify({ name: "@antelopejs/dms", version: "0.26.0", devDependencies: { "@antelopejs/mongodb": spec } }, null, 2)}\n`;
    const playground = (mongodb: string) =>
      [
        'import { defineConfig } from "@antelopejs/interface-core/config";',
        "",
        "export default defineConfig({",
        "  modules: {",
        '    playground: { source: { type: "local", path: "." } },',
        "    mongodb: {",
        "      source: {",
        '        type: "package",',
        '        package: "@antelopejs/mongodb",',
        `        version: "${mongodb}",`,
        "      },",
        '      config: { url: process.env.MONGO_URL ?? "mongodb://localhost:27017" },',
        "    },",
        '    api: { source: { type: "package", package: "@antelopejs/api", version: "1.7.13-next.204.g50cf018" } },',
        '    "auth-jwt": { source: { type: "package", package: "@antelopejs/auth-jwt", version: "^1.1.3" } },',
        "  },",
        "});",
        "",
      ].join("\n");
    const e2e = (mongodb: string) => `export default {\n  modules: {\n    mongodb: { source: { 'version': '${mongodb}', 'type': 'package', 'package': '@antelopejs/mongodb' } },\n  },\n};\n`;
    const bare = join(root, "repin-config-origin.git");
    const seed = join(root, "repin-config-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the mongodb preview", {
      "package.json": manifest("1.8.16-next.266.gc88c5e7"),
      "pnpm-lock.yaml": lockfile("1.8.16-next.266.gc88c5e7", "1.8.16-next.266.gc88c5e7", "@antelopejs/mongodb"),
      "playground/antelope.config.ts": playground("1.8.16-next.266.gc88c5e7"),
      "e2e/playground/antelope.config.ts": e2e("1.8.16-next.266.gd45e3b5"),
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-config-runner");
    git(root, "clone", "--quiet", bare, runner);
    const bin = join(root, "repin-config-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\n[ "$*" = "install --lockfile-only" ] && cat > pnpm-lock.yaml <<'LOCK'\n${lockfile(range, "1.9.0", "@antelopejs/mongodb")}LOCK\n`);
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = { ...hermeticGit, RUNNER_TEMP: join(root, "repin-config-temp"), GITHUB_TOKEN: "token", MODE: "repin", PATH: `${bin}:${process.env.PATH ?? ""}` };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(runStep(text, "Configure release identity", runner, env).status, 0);
    const ranges = runStep(text, "Apply dependency ranges", runner, { ...env, DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/mongodb": range }) });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    const installed = runStep(text, "Install dependencies", runner, env);
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(runStep(text, "Stage stable dependencies", runner, { ...env, LOCKFILE: "pnpm-lock.yaml" }).status, 0);
    const pushed = runStep(text, "Push the stable ranges", runner, { ...env, MESSAGE: message, GITHUB_REF_NAME: "main" });
    assert.equal(pushed.status, 0, pushed.stderr);
    const expected = {
      "package.json": manifest(range),
      "pnpm-lock.yaml": lockfile(range, "1.9.0", "@antelopejs/mongodb"),
      "playground/antelope.config.ts": playground(range),
      "e2e/playground/antelope.config.ts": e2e(range),
    };
    assert.deepEqual(git(bare, "show", "--format=", "--name-only", "main").split("\n").sort(), Object.keys(expected).sort());
    for (const [file, content] of Object.entries(expected)) assert.equal(`${git(bare, "show", `main:${file}`)}\n`, content, file);
  });
});

describe("release-npm.yml antelope.config.ts pins", () => {
  test("a repin run replaces the module lock of the preview an antelope.config.ts loads with the lock of its stable version", () => {
    const preview = "1.8.16-next.266.gc88c5e7";
    const range = ">=1.9.0 <1.10.0";
    const config = (mongodb: string) => `export default {\n  modules: {\n    mongodb: { source: { type: "package", package: "@antelopejs/mongodb", version: "${mongodb}" } },\n  },\n};\n`;
    const bare = join(root, "repin-lock-origin.git");
    const seed = join(root, "repin-lock-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: load the mongodb preview", {
      "package.json": `${JSON.stringify({ name: "@antelopejs/dms", version: "0.26.0" }, null, 2)}\n`,
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "e2e/playground/antelope.config.ts": config(preview),
      [`e2e/playground/antelope-lock/@antelopejs/mongodb@${preview}/pnpm-lock.yaml`]: "preview lock\n",
      "e2e/playground/antelope-lock/@antelopejs/api@1.7.13/pnpm-lock.yaml": "api lock\n",
      "playground/antelope.config.ts": config(preview),
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-lock-runner");
    git(root, "clone", "--quiet", bare, runner);
    const bin = join(root, "repin-lock-bin");
    const calls = join(root, "repin-lock-ajs-calls");
    mkdirSync(bin);
    mkdirSync(join(runner, "node_modules", ".bin"), { recursive: true });
    const ajs = join(runner, "node_modules", ".bin", "ajs");
    writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nexit 0\n");
    writeFileSync(
      ajs,
      `#!/bin/sh\n[ "$1 $2 $3 $4" = "project build --modules-only -p" ] || exit 1\necho "$5" >> '${calls}'\nmkdir -p "$5/antelope-lock/@antelopejs/mongodb@1.9.0"\necho 'stable lock' > "$5/antelope-lock/@antelopejs/mongodb@1.9.0/pnpm-lock.yaml"\n`,
    );
    for (const file of [join(bin, "pnpm"), ajs]) chmodSync(file, 0o755);
    const env = { ...hermeticGit, RUNNER_TEMP: join(root, "repin-lock-temp"), GITHUB_TOKEN: "token", MODE: "repin", INSTALL_DIRECTORY: ".", PATH: `${bin}:${process.env.PATH ?? ""}` };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(runStep(text, "Configure release identity", runner, env).status, 0);
    const ranges = runStep(text, "Apply dependency ranges", runner, { ...env, DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/mongodb": range }) });
    assert.equal(ranges.status, 0, ranges.stderr);
    for (const step of ["Install dependencies", "Record the module lock of each project whose antelope.config.ts pin moved"]) {
      const result = runStep(text, step, runner, env);
      assert.equal(result.status, 0, result.stderr);
    }
    assert.equal(runStep(text, "Stage stable dependencies", runner, { ...env, LOCKFILE: "pnpm-lock.yaml" }).status, 0);
    const pushed = runStep(text, "Push the stable ranges", runner, { ...env, MESSAGE: ranges.outputs.replace(/^message=/, "").trim(), GITHUB_REF_NAME: "main" });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.deepEqual(git(bare, "show", "--format=", "--name-status", "main").split("\n").sort(), [
      "A\te2e/playground/antelope-lock/@antelopejs/mongodb@1.9.0/pnpm-lock.yaml",
      `D\te2e/playground/antelope-lock/@antelopejs/mongodb@${preview}/pnpm-lock.yaml`,
      "M\te2e/playground/antelope.config.ts",
      "M\tplayground/antelope.config.ts",
    ]);
    assert.equal(readText(calls), "e2e/playground\n");
  });

  test("Apply dependency ranges moves a preview that only an antelope.config.ts pins, and still refuses a name nothing pins", () => {
    const config = (version: string) => `export default {\n  modules: {\n    automation: { source: { type: "package", package: "@antelopejs/dms-automation", version: "${version}" } },\n  },\n};\n`;
    const { directory } = repository("release-config-only", {
      "package.json": `${JSON.stringify({ name: "@antelopejs/dms-lang", version: "0.4.0" }, null, 2)}\n`,
      "playground/antelope.config.ts": config("0.12.1-next.266.gc88c5e7"),
    });
    const applied = runStep(text, "Apply dependency ranges", directory, { MODE: "repin", DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/dms-automation": ">=0.13.0 <0.14.0" }) });
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(applied.outputs, "message=fix(deps): depend on the stable @antelopejs/dms-automation\n");
    assert.equal(readText(join(directory, "playground/antelope.config.ts")), config(">=0.13.0 <0.14.0"));
    const absent = runStep(text, "Apply dependency ranges", directory, { DEPENDENCY_RANGES: '{"@antelopejs/nope":"~1.0.0"}' });
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /pins to a preview: @antelopejs\/nope$/m);
  });
});
