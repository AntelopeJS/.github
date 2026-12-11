import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";

describe("release-npm.yml", () => {
  test("Apply dependency ranges keeps the tabs of a nested package.json it rewrites", () => {
    const nested = {
      name: "@antelopejs/x-frontend",
      devDependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234" },
    };
    const stable = {
      name: "@antelopejs/x-frontend",
      devDependencies: { "@antelopejs/core": ">=0.6.0 <0.7.0" },
    };
    const bare = join(root, "nested-tabs-origin.git");
    const seed = join(root, "nested-tabs-seed");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(root, "clone", "--quiet", bare, seed);
    commitFiles(seed, "chore: pin the core preview", {
      "package.json": `${JSON.stringify({ name: "@antelopejs/x", devDependencies: nested.devDependencies }, null, "\t")}\n`,
      "frontend-vue/package.json": `${JSON.stringify(nested, null, "\t")}\n`,
    });
    git(seed, "push", "--quiet", "origin", "main");
    const runner = join(root, "nested-tabs-runner");
    git(root, "clone", "--quiet", bare, runner);
    const applied = runStep(text, "Apply dependency ranges", runner, {
      ...hermeticGit,
      DEPENDENCY_RANGES: JSON.stringify({
        "@antelopejs/core": ">=0.6.0 <0.7.0",
      }),
    });
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(
      readText(join(runner, "frontend-vue/package.json")),
      `${JSON.stringify(stable, null, "\t")}\n`,
    );
  });
});
