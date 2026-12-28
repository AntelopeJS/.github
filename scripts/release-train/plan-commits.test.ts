import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commitLevel,
  revertedCommits,
  withoutReverts,
} from "./commit-levels.ts";
import { type Commit } from "./plan-types.ts";
import { readText } from "./helpers/read.ts";
import { commit, plan, source } from "./helpers/plan-sources.ts";

describe("commitLevel", () => {
  test("a breaking change is a minor, any other releasable type a patch", () => {
    assert.equal(commitLevel("feat(query)!: drop the cursor", ""), "minor");
    assert.equal(
      commitLevel("fix: x", "Details.\n\nBREAKING CHANGE: the cursor is gone"),
      "minor",
    );
    assert.equal(
      commitLevel("refactor: x", "BREAKING-CHANGE: renamed"),
      "minor",
    );
    assert.equal(
      commitLevel("Drop the old API", "BREAKING CHANGE: use the new one"),
      "minor",
    );
    for (const type of ["feat", "fix", "perf", "refactor", "types", "revert"]) {
      assert.equal(commitLevel(`${type}(scope): x`, ""), "patch", type);
    }
  });

  test("the pull request title check accepts a revert, which releases a patch", () => {
    const workflow = readText(
      new URL("../../.github/workflows/ci-node.yml", import.meta.url),
    );
    const pattern = /pattern='([^']+)'/.exec(workflow)?.[1];
    assert.ok(pattern, "ci-node.yml has a title pattern");
    assert.match(
      "revert(builder): restore the sample rows",
      new RegExp(pattern),
    );
    assert.equal(
      commitLevel("revert(builder): restore the sample rows", ""),
      "patch",
    );
  });

  test("tooling types, unparsed subjects and merges release nothing", () => {
    for (const subject of [
      "build: x",
      "ci(release): x",
      "chore: x",
      "test: x",
      "docs: x",
      "style: x",
      "Update README",
      "Merge pull request #12 from a/b",
    ]) {
      assert.equal(commitLevel(subject, ""), null, subject);
    }
  });
});

describe("withoutReverts", () => {
  const breaking = commit("refactor(builder)!: remove the sample rows (#1093)");
  const fix = commit("fix(builder): close the cursor (#1094)");
  const restore = commit(
    "refactor(builder): restore the sample rows (#1098)",
    "",
    [{ sha: breaking.sha }],
  );
  const levelOf = (commits: Commit[]) => {
    const found = plan([
      {
        ...source("builder", "0.5.2", []),
        commits: withoutReverts(commits),
        notes: withoutReverts(commits),
      },
    ]).entries[0];
    return found?.status === "release" ? found.level : found?.status;
  };

  test("a commit and its revert in the same range count for nothing, so the level is the other commits'", () => {
    assert.deepEqual(withoutReverts([restore, fix, breaking]), [fix]);
    assert.equal(levelOf([restore, fix, breaking]), "patch");
    assert.equal(levelOf([restore, breaking]), "unchanged");
  });

  test("a revert that names two commits cancels both", () => {
    const other = commit("feat(builder)!: drop the cursor (#1095)");
    const both = commit("revert: restore the rows and the cursor (#1099)", "", [
      { sha: breaking.sha },
      { sha: other.sha },
    ]);
    assert.deepEqual(withoutReverts([both, other, fix, breaking]), [fix]);
  });

  test("an abbreviated SHA names the commit it reverts", () => {
    const short = commit("revert: remove the sample rows", "", [
      { sha: breaking.sha.slice(0, 9) },
    ]);
    assert.deepEqual(withoutReverts([short, fix, breaking]), [fix]);
  });

  test("a pull request number names the squash commit whose subject ends with it", () => {
    const byPull = commit(
      "refactor(builder): restore the sample rows (#1098)",
      "",
      [{ pull: 1093 }],
    );
    assert.deepEqual(withoutReverts([byPull, fix, breaking]), [fix]);
    assert.deepEqual(
      withoutReverts([commit("revert: x", "", [{ pull: 109 }]), breaking])
        .length,
      2,
    );
  });

  test("a revert of a commit older than the range counts as a change", () => {
    const older = commit("revert: drop the cursor", "", [
      { sha: "0123456789abcdef0123456789abcdef01234567" },
    ]);
    assert.deepEqual(withoutReverts([older]), [older]);
    assert.equal(levelOf([older]), "patch");
  });

  test("a revert of a revert cancels that revert and leaves the first commit", () => {
    const again = commit(
      "refactor(builder)!: remove the sample rows again (#1100)",
      "",
      [{ sha: restore.sha }],
    );
    assert.deepEqual(withoutReverts([again, restore, fix, breaking]), [
      fix,
      breaking,
    ]);
    assert.equal(levelOf([again, restore, fix, breaking]), "minor");
  });

  test("reads the commits a message reverts from git's line and from a reference to a pull request of the same repository", () => {
    const body =
      "Restores it.\n\nThis reverts commit daa3203f4.\nReverts antelopejs/DMS#1093\nReverts AntelopeJS/other#7";
    assert.deepEqual(revertedCommits(body, "AntelopeJS/dms"), [
      { sha: "daa3203f4" },
      { pull: 1093 },
    ]);
    assert.deepEqual(
      revertedCommits(
        "Mentions This reverts commit daa3203f4 inline.",
        "AntelopeJS/dms",
      ),
      [],
    );
  });
});
