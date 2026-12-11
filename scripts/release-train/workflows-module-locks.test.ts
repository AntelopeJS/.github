import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  repository,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";

describe("release-npm.yml antelope.config.ts pins", () => {
  test("a repin run replaces the module lock of the preview an antelope.config.ts loads with the lock of its stable version", () => {
    const preview = "1.8.16-next.266.gc88c5e7";
    const range = ">=1.9.0 <1.10.0";
    const config = (mongodb: string) =>
      `export default {\n  modules: {\n    mongodb: { source: { type: "package", package: "@antelopejs/mongodb", version: "${mongodb}" } },\n  },\n};\n`;
    const bare = join(root, "repin-lock-origin.git");
    const seed = join(root, "repin-lock-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: load the mongodb preview", {
      "package.json": `${JSON.stringify({ name: "@antelopejs/dms", version: "0.26.0" }, null, 2)}\n`,
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "e2e/playground/antelope.config.ts": config(preview),
      [`e2e/playground/antelope-lock/@antelopejs/mongodb@${preview}/pnpm-lock.yaml`]:
        "preview lock\n",
      "e2e/playground/antelope-lock/@antelopejs/api@1.7.13/pnpm-lock.yaml":
        "api lock\n",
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
    const env = {
      ...hermeticGit,
      RUNNER_TEMP: join(root, "repin-lock-temp"),
      GITHUB_TOKEN: "token",
      MODE: "repin",
      INSTALL_DIRECTORY: ".",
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
    for (const step of [
      "Install dependencies",
      "Record the module lock of each project whose antelope.config.ts or antelope.test.ts pin moved",
    ]) {
      const result = runStep(text, step, runner, env);
      assert.equal(result.status, 0, result.stderr);
    }
    assert.equal(
      runStep(text, "Stage stable dependencies", runner, {
        ...env,
        LOCKFILE: "pnpm-lock.yaml",
      }).status,
      0,
    );
    const pushed = runStep(text, "Push the stable ranges", runner, {
      ...env,
      MESSAGE: ranges.outputs.replace(/^message=/, "").trim(),
      GITHUB_REF_NAME: "main",
    });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.deepEqual(
      git(bare, "show", "--format=", "--name-status", "main")
        .split("\n")
        .sort(),
      [
        "A\te2e/playground/antelope-lock/@antelopejs/mongodb@1.9.0/pnpm-lock.yaml",
        `D\te2e/playground/antelope-lock/@antelopejs/mongodb@${preview}/pnpm-lock.yaml`,
        "M\te2e/playground/antelope.config.ts",
        "M\tplayground/antelope.config.ts",
      ],
    );
    assert.equal(readText(calls), "e2e/playground\n");
  });

  test("Apply dependency ranges moves a preview that only an antelope.config.ts pins, and still refuses a name nothing pins", () => {
    const config = (version: string) =>
      `export default {\n  modules: {\n    automation: { source: { type: "package", package: "@antelopejs/dms-automation", version: "${version}" } },\n  },\n};\n`;
    const { directory } = repository("release-config-only", {
      "package.json": `${JSON.stringify({ name: "@antelopejs/dms-lang", version: "0.4.0" }, null, 2)}\n`,
      "playground/antelope.config.ts": config("0.12.1-next.266.gc88c5e7"),
    });
    const applied = runStep(text, "Apply dependency ranges", directory, {
      MODE: "repin",
      DEPENDENCY_RANGES: JSON.stringify({
        "@antelopejs/dms-automation": ">=0.13.0 <0.14.0",
      }),
    });
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(
      applied.outputs,
      "message=fix(deps): depend on the stable @antelopejs/dms-automation\n",
    );
    assert.equal(
      readText(join(directory, "playground/antelope.config.ts")),
      config(">=0.13.0 <0.14.0"),
    );
    const absent = runStep(text, "Apply dependency ranges", directory, {
      DEPENDENCY_RANGES: '{"@antelopejs/nope":"~1.0.0"}',
    });
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /pins to a preview: @antelopejs\/nope$/m);
  });
});

describe("release-npm.yml antelope.test.ts pins", () => {
  test("a repin run moves the preview an antelope.test.ts loads and replaces its module lock next to the module's package.json", () => {
    const preview = "0.26.0-next.12.gc88c5e7";
    const range = ">=0.26.0 <0.27.0";
    const config = (dms: string) =>
      `export default defineConfig({\n  modules: {\n    dms: {\n      source: {\n        type: "package",\n        package: "@antelopejs/dms",\n        version: "${dms}",\n      },\n    },\n  },\n});\n`;
    const module = (name: string, test: string) =>
      `${JSON.stringify({ name, version: "0.4.0", antelopeJs: { test } }, null, 2)}\n`;
    const bare = join(root, "repin-test-origin.git");
    const seed = join(root, "repin-test-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: test against the dms preview", {
      "package.json": module("@antelopejs/dms-marketing", "antelope.test.ts"),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "antelope.test.ts": config(preview),
      [`antelope-lock/@antelopejs/dms@${preview}/package-lock.json`]:
        "preview lock\n",
      "antelope-lock/@antelopejs/api@1.7.13/package-lock.json": "api lock\n",
      "packages/mail/package.json": module(
        "@antelopejs/mail",
        "src/test/antelope.test.ts",
      ),
      "packages/mail/src/test/antelope.test.ts": config(preview),
      [`packages/mail/antelope-lock/@antelopejs/dms@${preview}/package-lock.json`]:
        "preview lock\n",
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "repin-test-runner");
    git(root, "clone", "--quiet", bare, runner);
    const bin = join(root, "repin-test-bin");
    const calls = join(root, "repin-test-ajs-calls");
    mkdirSync(bin);
    mkdirSync(join(runner, "node_modules", ".bin"), { recursive: true });
    const ajs = join(runner, "node_modules", ".bin", "ajs");
    writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nexit 0\n");
    writeFileSync(
      ajs,
      `#!/bin/sh\n[ "$1 $2 $3 $4" = "project build --modules-only -p" ] || exit 1\ncat "$5/antelope.config.ts" >> '${calls}'\nmkdir -p "$5/antelope-lock/@antelopejs/dms@0.26.0"\necho 'stable lock' > "$5/antelope-lock/@antelopejs/dms@0.26.0/package-lock.json"\n`,
    );
    for (const file of [join(bin, "pnpm"), ajs]) chmodSync(file, 0o755);
    const env = {
      ...hermeticGit,
      RUNNER_TEMP: join(root, "repin-test-temp"),
      GITHUB_TOKEN: "token",
      MODE: "repin",
      INSTALL_DIRECTORY: ".",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    };
    mkdirSync(env.RUNNER_TEMP);
    assert.equal(
      runStep(text, "Configure release identity", runner, env).status,
      0,
    );
    const ranges = runStep(text, "Apply dependency ranges", runner, {
      ...env,
      DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/dms": range }),
    });
    assert.equal(ranges.status, 0, ranges.stderr);
    for (const step of [
      "Install dependencies",
      "Record the module lock of each project whose antelope.config.ts or antelope.test.ts pin moved",
    ]) {
      const result = runStep(text, step, runner, env);
      assert.equal(result.status, 0, result.stderr);
    }
    assert.equal(
      runStep(text, "Stage stable dependencies", runner, {
        ...env,
        LOCKFILE: "pnpm-lock.yaml",
      }).status,
      0,
    );
    const pushed = runStep(text, "Push the stable ranges", runner, {
      ...env,
      MESSAGE: ranges.outputs.replace(/^message=/, "").trim(),
      GITHUB_REF_NAME: "main",
    });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.deepEqual(
      git(bare, "show", "--format=", "--name-status", "main")
        .split("\n")
        .sort(),
      [
        "A\tantelope-lock/@antelopejs/dms@0.26.0/package-lock.json",
        "A\tpackages/mail/antelope-lock/@antelopejs/dms@0.26.0/package-lock.json",
        `D\tantelope-lock/@antelopejs/dms@${preview}/package-lock.json`,
        `D\tpackages/mail/antelope-lock/@antelopejs/dms@${preview}/package-lock.json`,
        "M\tantelope.test.ts",
        "M\tpackages/mail/src/test/antelope.test.ts",
      ],
    );
    for (const file of [
      "antelope.test.ts",
      "packages/mail/src/test/antelope.test.ts",
    ])
      assert.equal(
        `${git(bare, "show", `main:${file}`)}\n`,
        config(range),
        file,
      );
    assert.equal(
      readText(calls).match(
        /"package": "@antelopejs\/dms",\s*"version": ">=0\.26\.0 <0\.27\.0"/g,
      )?.length,
      2,
      readText(calls),
    );
  });
});
