import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { git, leg, root } from "./helpers/harness.ts";
import { LOCKS, lockCommit, tierOf } from "./helpers/tier-lock-commit.ts";

describe("the module-locks commit of a Renovate pull request", () => {
  test("fetches the parent of the lock commit that a shallow checkout lacks", () => {
    const upstream = lockCommit("locks-upstream", {});
    const origin = join(root, "locks-origin.git");
    git(root, "clone", "--quiet", "--bare", upstream.cwd, origin);
    const cwd = join(root, "locks-shallow");
    git(root, "clone", "--quiet", "--depth=1", `file://${origin}`, cwd);
    assert.equal(leg(upstream.github, {}, "all", cwd).tier, "none");
  });

  test("runs nothing on the lock commit of a run whose other jobs passed", () => {
    assert.equal(
      tierOf("locks-passed", {
        files: [
          "antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
          "packages/m/antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
        ],
      }),
      "none",
    );
  });

  test("runs the checks on a lock commit without the Checks-Passed trailer", () => {
    assert.equal(tierOf("locks-unchecked", { message: [LOCKS] }), "full");
  });

  test("runs the checks on a commit with the trailer that changes more than the locks, or that another author made", () => {
    assert.equal(
      tierOf("locks-and-source", {
        files: [
          "antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
          "src/index.ts",
        ],
      }),
      "full",
    );
    assert.equal(
      tierOf("locks-by-hand", { author: "dev <dev@example.com>" }),
      "full",
    );
  });

  test("runs the checks on a lock commit outside a Renovate branch of the repository", () => {
    assert.equal(tierOf("locks-feature", {}, "feat/x"), "full");
    assert.equal(
      tierOf("locks-fork", {}, "renovate/antelopejs-api", "someone/example"),
      "full",
    );
  });
});
