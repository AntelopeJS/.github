import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkout,
  firstCommit,
  head,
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
});
