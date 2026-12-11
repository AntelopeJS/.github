import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { JsonObject } from "./json.ts";
import { readText } from "./helpers/read.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  packageDirectory,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";
import { lockfile } from "./helpers/release-npm.ts";

describe("release-npm.yml repin of the devDependency ranges", () => {
  test("a repin run commits the devDependency ranges to the default branch, and refuses a runtime pin or no range", () => {
    const preview = "0.4.3-next.117.g3645dff";
    const manifest = (spec: string) =>
      `${JSON.stringify({ name: "@antelopejs/m", version: "1.8.6", devDependencies: { "@antelopejs/interface-database": spec } }, null, 2)}\n`;
    const bare = join(root, "repin-origin.git");
    const seed = join(root, "repin-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the interface preview", {
      "package.json": manifest(preview),
      "pnpm-lock.yaml": lockfile(preview, preview),
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-runner");
    git(root, "clone", "--quiet", bare, runner);
    const env = {
      ...hermeticGit,
      RUNNER_TEMP: join(root, "repin-temp"),
      GITHUB_TOKEN: "token",
    };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(
      runStep(text, "Configure release identity", runner, env).status,
      0,
    );
    const ranges = runStep(text, "Apply dependency ranges", runner, {
      ...env,
      MODE: "repin",
      DEPENDENCY_RANGES: '{"@antelopejs/interface-database":">=0.5.0 <0.6.0"}',
    });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    assert.equal(
      message,
      "fix(deps): depend on the stable @antelopejs/interface-database",
    );
    writeFileSync(
      join(runner, "pnpm-lock.yaml"),
      lockfile(">=0.5.0 <0.6.0", "0.5.0"),
    );
    assert.equal(
      runStep(text, "Stage stable dependencies", runner, {
        ...env,
        LOCKFILE: "pnpm-lock.yaml",
      }).status,
      0,
    );
    const pushed = runStep(text, "Push the stable ranges", runner, {
      ...env,
      MESSAGE: message,
      GITHUB_REF_NAME: "main",
    });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.equal(git(bare, "log", "-1", "--format=%s", "main"), message);
    assert.equal(
      `${git(bare, "show", "main:package.json")}\n`,
      manifest(">=0.5.0 <0.6.0"),
    );
    assert.deepEqual(git(bare, "branch", "--list"), "* main");
    assert.deepEqual(git(bare, "tag", "--list"), "");

    const runtime = packageDirectory(`release-repin-runtime`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234" },
      devDependencies: { "@antelopejs/db": "0.5.0-next.2.gabc1234" },
    });
    const refused = runStep(text, "Apply dependency ranges", runtime, {
      MODE: "repin",
      DEPENDENCY_RANGES:
        '{"@antelopejs/core":">=0.6.0 <0.7.0","@antelopejs/db":">=0.5.0 <0.6.0"}',
    });
    assert.deepEqual([refused.status, refused.outputs], [1, ""]);
    assert.match(
      refused.stderr,
      /a runtime pin needs a release: @antelopejs\/core$/m,
    );
    const empty = runStep(text, "Apply dependency ranges", runtime, {
      MODE: "repin",
      DEPENDENCY_RANGES: "{}",
    });
    assert.deepEqual([empty.status, empty.outputs], [1, ""]);
  });
});

describe("release-npm.yml repin of every package.json", () => {
  test("a repin run moves the preview pin of every package.json of the repository to the stable range, workspace or not", () => {
    const preview = "0.9.0-next.4.g1a2b3c4";
    const range = ">=0.9.0 <0.10.0";
    const manifest = (name: string, fields: JsonObject) =>
      `${JSON.stringify({ name, version: "1.0.0", ...fields }, null, 2)}\n`;
    const manifests = (spec: string) => ({
      "packages/automation/package.json": manifest("@antelopejs/automation", {
        devDependencies: { "@antelopejs/frontend": spec },
      }),
      "packages/automation/frontend-vue/package.json": manifest(
        "frontend-vue",
        { dependencies: { "@antelopejs/frontend": spec } },
      ),
      "packages/automation/playground/package.json": manifest("playground", {
        devDependencies: {
          "@antelopejs/frontend": spec,
          "@antelopejs/other": "1.0.0-next.1.gabc1234",
        },
      }),
    });
    const kept = {
      "package.json": manifest("workspace", {
        devDependencies: { "@antelopejs/frontend": "^0.8.0" },
      }),
      "packages/interface/package.json": manifest("@antelopejs/interface", {
        dependencies: { "@antelopejs/other": "1.0.0-next.1.gabc1234" },
      }),
      "packages/automation/test/malformed/package.json":
        '{ "devDependencies": { "@antelopejs/frontend": "0.9.0-next.4.g1a2b3c4"\n',
      "packages/automation/test/null/package.json": "null\n",
    };
    const bare = join(root, "repin-all-origin.git");
    const seed = join(root, "repin-all-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the frontend preview", {
      ...kept,
      ...manifests(preview),
      "pnpm-lock.yaml": `${preview}\n`,
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-all-runner");
    git(root, "clone", "--quiet", bare, runner);
    const env = {
      ...hermeticGit,
      RUNNER_TEMP: join(root, "repin-all-temp"),
      GITHUB_TOKEN: "token",
    };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(
      runStep(text, "Configure release identity", runner, env).status,
      0,
    );
    const ranges = runStep(
      text,
      "Apply dependency ranges",
      join(runner, "packages", "automation"),
      {
        ...env,
        MODE: "repin",
        DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/frontend": range }),
      },
    );
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    writeFileSync(join(runner, "pnpm-lock.yaml"), `${range}\n`);
    assert.equal(
      runStep(text, "Stage stable dependencies", runner, {
        ...env,
        LOCKFILE: "pnpm-lock.yaml",
      }).status,
      0,
    );
    assert.equal(
      runStep(text, "Push the stable ranges", runner, {
        ...env,
        MESSAGE: message,
        GITHUB_REF_NAME: "main",
      }).status,
      0,
    );
    const committed = git(bare, "show", "--format=", "--name-only", "main")
      .split("\n")
      .sort();
    assert.deepEqual(
      committed,
      [...Object.keys(manifests(range)), "pnpm-lock.yaml"].sort(),
    );
    for (const [file, content] of Object.entries({
      ...kept,
      ...manifests(range),
    })) {
      assert.equal(`${git(bare, "show", `main:${file}`)}\n`, content, file);
    }
  });
});

describe("release-npm.yml repin outside the install workspace", () => {
  test("a repin run refreshes and commits the lockfile of a project outside the install workspace", () => {
    const preview = "0.9.0-next.4.g1a2b3c4";
    const range = ">=0.9.0 <0.10.0";
    const manifest = (name: string, spec: string) =>
      `${JSON.stringify({ name, version: "1.0.0", devDependencies: { "@antelopejs/frontend": spec } }, null, 2)}\n`;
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
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh\ncd "$2"\necho "$PWD" >> '${join(root, "repin-outer-calls")}'\necho "$*" >> '${join(root, "repin-outer-args")}'\nprintf '${range}\\n' > pnpm-lock.yaml\n`,
    );
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = {
      ...hermeticGit,
      RUNNER_TEMP: join(root, "repin-outer-temp"),
      GITHUB_TOKEN: "token",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(
      runStep(text, "Configure release identity", runner, env).status,
      0,
    );
    const ranges = runStep(text, "Apply dependency ranges", runner, {
      ...env,
      MODE: "repin",
      DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/frontend": range }),
    });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    writeFileSync(join(runner, "pnpm-lock.yaml"), `${range}\n`);
    const locked = runStep(
      text,
      "Lock each project outside the install workspace whose manifest moved to the stable range",
      runner,
      { ...env, INSTALL_DIRECTORY: "." },
    );
    assert.equal(locked.status, 0, locked.stderr);
    assert.deepEqual(
      readText(join(root, "repin-outer-calls")).trim().split("\n"),
      [realpathSync(join(runner, outer))],
    );
    const flags = readText(join(root, "repin-outer-args")).trim().split(" ");
    assert.ok(
      flags.includes("--reporter=append-only"),
      "the lock step keeps pnpm's errors in the log",
    );
    assert.ok(!flags.includes("--reporter=silent"));
    assert.equal(
      runStep(text, "Stage stable dependencies", runner, {
        ...env,
        LOCKFILE: "pnpm-lock.yaml",
      }).status,
      0,
    );
    assert.equal(
      runStep(text, "Push the stable ranges", runner, {
        ...env,
        MESSAGE: message,
        GITHUB_REF_NAME: "main",
      }).status,
      0,
    );
    assert.equal(
      `${git(bare, "show", `main:${outer}/pnpm-lock.yaml`)}\n`,
      `${range}\n`,
    );
    assert.equal(
      `${git(bare, "show", "main:packages/other/pnpm-lock.yaml")}\n`,
      "other\n",
    );
  });
});

describe("release-npm.yml repin of the config pins and the lockfile", () => {
  test("a repin run moves the preview pin of package.json, each antelope.config.ts and the lockfile to the stable range", () => {
    const range = ">=1.9.0 <1.10.0";
    const manifest = (spec: string) =>
      `${JSON.stringify({ name: "@antelopejs/dms", version: "0.26.0", devDependencies: { "@antelopejs/mongodb": spec } }, null, 2)}\n`;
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
    const e2e = (mongodb: string) =>
      `export default {\n  modules: {\n    mongodb: { source: { 'version': '${mongodb}', 'type': 'package', 'package': '@antelopejs/mongodb' } },\n  },\n};\n`;
    const bare = join(root, "repin-config-origin.git");
    const seed = join(root, "repin-config-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the mongodb preview", {
      "package.json": manifest("1.8.16-next.266.gc88c5e7"),
      "pnpm-lock.yaml": lockfile(
        "1.8.16-next.266.gc88c5e7",
        "1.8.16-next.266.gc88c5e7",
        "@antelopejs/mongodb",
      ),
      "playground/antelope.config.ts": playground("1.8.16-next.266.gc88c5e7"),
      "e2e/playground/antelope.config.ts": e2e("1.8.16-next.266.gd45e3b5"),
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-config-runner");
    git(root, "clone", "--quiet", bare, runner);
    const bin = join(root, "repin-config-bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh\n[ "$*" = "install --lockfile-only" ] && cat > pnpm-lock.yaml <<'LOCK'\n${lockfile(range, "1.9.0", "@antelopejs/mongodb")}LOCK\n`,
    );
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = {
      ...hermeticGit,
      RUNNER_TEMP: join(root, "repin-config-temp"),
      GITHUB_TOKEN: "token",
      MODE: "repin",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(
      runStep(text, "Configure release identity", runner, env).status,
      0,
    );
    const ranges = runStep(text, "Apply dependency ranges", runner, {
      ...env,
      DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/mongodb": range }),
    });
    assert.equal(ranges.status, 0, ranges.stderr);
    const message = ranges.outputs.replace(/^message=/, "").trim();
    const installed = runStep(text, "Install dependencies", runner, env);
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(
      runStep(text, "Stage stable dependencies", runner, {
        ...env,
        LOCKFILE: "pnpm-lock.yaml",
      }).status,
      0,
    );
    const pushed = runStep(text, "Push the stable ranges", runner, {
      ...env,
      MESSAGE: message,
      GITHUB_REF_NAME: "main",
    });
    assert.equal(pushed.status, 0, pushed.stderr);
    const expected = {
      "package.json": manifest(range),
      "pnpm-lock.yaml": lockfile(range, "1.9.0", "@antelopejs/mongodb"),
      "playground/antelope.config.ts": playground(range),
      "e2e/playground/antelope.config.ts": e2e(range),
    };
    assert.deepEqual(
      git(bare, "show", "--format=", "--name-only", "main").split("\n").sort(),
      Object.keys(expected).sort(),
    );
    for (const [file, content] of Object.entries(expected))
      assert.equal(`${git(bare, "show", `main:${file}`)}\n`, content, file);
  });
});
