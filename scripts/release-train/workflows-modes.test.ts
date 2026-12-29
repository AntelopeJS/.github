import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  checkout,
  firstCommit,
  head,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";
import { mode } from "./helpers/release-npm-mode.ts";

describe("release-npm.yml resolve release mode", () => {
  test("Resolve release mode previews a dispatch with preview of the default branch or a work/* branch, previews a pull request, releases a dispatch on the default branch, and refuses any other event", () => {
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", {
        commit: "",
        preview: "true",
      }).outputs,
      "mode=preview\ntag=next\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/work/ant-12-cache", {
        commit: "",
        preview: "true",
      }).outputs,
      "mode=preview\ntag=next\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", {
        version: "0.5.0",
        preview: "true",
      }).outputs,
      "mode=preview\ntag=next\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/next", {
        commit: "",
        preview: "true",
      }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/feat/work/x", {
        commit: "",
        preview: "true",
      }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/tags/v1.0.0", {
        commit: "",
        preview: "true",
      }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0" })
        .outputs,
      "mode=stable\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", {
        version: "0.5.0",
        commit: "",
      }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", {
        version: "0.5.0",
        commit: head.slice(0, 7),
      }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main").outputs,
      "mode=repin\n",
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", { commit: "" }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/main", { version: "0.5.0-next.1" })
        .status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/next", { version: "0.5.0" }).status,
      1,
    );
    assert.equal(
      mode("workflow_dispatch", "refs/heads/work/x", { version: "0.5.0" })
        .status,
      1,
    );
    assert.deepEqual(
      mode("pull_request", "refs/pull/12/merge", {
        commit: "",
        pullRequest: "12",
      }).outputs,
      "mode=pull-request\ntag=pr-12\n",
    );
    assert.equal(
      mode("pull_request_target", "refs/heads/main", {
        commit: "",
        pullRequest: "12",
      }).status,
      1,
    );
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
});

describe("release-npm.yml planned commit", () => {
  test("Check the planned commit refuses a branch that moved since the plan", () => {
    const check = (commit: string) =>
      runStep(text, "Check the planned commit", checkout, {
        RELEASE_COMMIT: commit,
        GITHUB_REF_NAME: "main",
      });
    assert.equal(check(head).status, 0);
    const moved = check(firstCommit);
    assert.equal(moved.status, 1);
    assert.equal(
      moved.stderr,
      `main moved since the plan: HEAD is ${head}, the plan released ${firstCommit}. Run the release train again.\n`,
    );
  });

  test("Validate package directory accepts directories inside GITHUB_WORKSPACE and refuses paths outside or missing package.json", () => {
    const base = join(root, "validate-pkg-dir");
    const workspace = join(base, "repo");
    const outside = join(base, "outside");
    mkdirSync(join(workspace, "packages", "x"), { recursive: true });
    mkdirSync(join(workspace, "empty"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(workspace, "package.json"), "{}\n");
    writeFileSync(join(workspace, "packages", "x", "package.json"), "{}\n");
    writeFileSync(join(outside, "package.json"), "{}\n");
    writeFileSync(join(workspace, "file.txt"), "x\n");
    symlinkSync(join(workspace, "packages", "x"), join(workspace, "link-in"));
    symlinkSync(outside, join(workspace, "link-out"));

    const check = (directory: string) =>
      runStep(text, "Validate package directory", workspace, {
        GITHUB_WORKSPACE: workspace,
        PACKAGE_DIRECTORY: directory,
      });

    for (const ok of [".", "packages/x", "./packages/x", "link-in"])
      assert.equal(check(ok).status, 0, ok);
    for (const bad of [
      "",
      workspace,
      "..",
      "../outside",
      "link-out",
      "missing",
      "file.txt",
      "empty",
    ])
      assert.equal(check(bad).status, 1, bad);
  });
});
