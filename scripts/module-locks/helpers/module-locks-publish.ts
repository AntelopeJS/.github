import { BRANCH, PUBLISH, refresh } from "./module-locks.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { readText } from "./read.ts";
import { root, runStep, write } from "./workflow.ts";

export const QUEUED = {
  mergeQueue: { id: "MQ_1" },
  pullRequest: { autoMergeRequest: null, isInMergeQueue: false },
};
export const OPEN = JSON.stringify([{ number: 5, isCrossRepository: false }]);

export function publish(env: {
  repository?: string;
  base?: string;
  state?: string;
  open?: string;
  repo?: object;
  refs?: string;
  tip?: string;
}): string[] {
  const temp = mkdtempSync(join(root, "publish-"));
  write(join(temp, "module-locks"), { "body.md": "body\n" });
  const log = join(temp, "gh.log");
  const step = runStep(refresh, PUBLISH, root, {
    RUNNER_TEMP: temp,
    GH_LOG: log,
    GITHUB_REPOSITORY: env.repository ?? "AntelopeJS/api",
    BASE: env.base ?? "main",
    BRANCH,
    TITLE: "build(deps): update the AntelopeJS module locks",
    RUN_URL: "https://example.com/run",
    STATE: env.state ?? "changed",
    GH_OPEN: env.open ?? "[]",
    GH_GRAPHQL: JSON.stringify({ data: { repository: env.repo ?? QUEUED } }),
    GH_REFS: env.refs ?? "[]",
    GH_TIP: env.tip ?? "",
  });
  assert.equal(step.status, 0, step.stderr);
  return existsSync(log) ? readText(log).trimEnd().split("\n") : [];
}
/** The last commit of a branch, as the commits endpoint answers it, once a person amended the bot's commit. */
export const AMENDED = JSON.stringify({
  commit: {
    author: {
      email: "41898282+github-actions[bot]@users.noreply.github.com",
    },
    committer: { email: "person@example.com" },
  },
});
export const merges = (calls: string[]): string[] =>
  calls.filter((call) => call.startsWith("gh pr merge"));
export const deletes = (calls: string[]): string[] =>
  calls.filter((call) => call.startsWith("gh api -X DELETE"));
