import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { readText } from "../../release-train/helpers/read.ts";
import { repoFile, root, runStep, runs, write } from "./workflow.ts";

export const refresh = repoFile(".github/workflows/module-locks-refresh.yml");
export const renovate = repoFile(".github/workflows/module-locks-renovate.yml");
export const committed = repoFile(
  ".github/actions/module-locks-committed/action.yml",
);
export const ciNode = repoFile(".github/workflows/ci-node.yml");

export const UPDATE =
  "Run ajs project modules update --fix in each project, a second time when the first run fails, until a core release carries AntelopeJS/antelopejs#535";
export const DESCRIBE = "Describe the refresh";
export const FIND = "Find the module locks the job wrote";
export const FAIL = "Fail on the module locks the job wrote";
export const PRUNE = "Delete the locks of the versions the bump replaces";
export const COPY = "Copy the recorded locks into the checkout";
export const COMMIT = "Commit the locks";
export const RUN = "Find whether every other job of the run passed";
export const WAIT = "Wait for the other jobs of the run that still run";
export const RECORDED = "Find the module locks the run recorded";
export const COLLECT = "Collect the locks the install recorded";
export const INSTALL =
  "Record the locks of the bumped modules with ajs project modules install in each project";
export const LOCK_COMMIT =
  "build(deps): record the module locks of the bumped modules";
export const BRANCH = "antelopejs/module-locks";
export const CHECK = "Check the refresh patch";
export const PUBLISH =
  "Open, update or close the pull request, and turn on its auto-merge";
export const BASE = "Choose the branch the pull request targets";
export const REFRESH_SYNC =
  "Run the repository's sync script, so the files antelopejs-sync writes follow the refreshed ranges";
export const FOLLOW =
  "Move each version the refresh moved in antelope.config.ts into the project's src/test/antelope.test.ts too, when its range no longer accepts it";
export const RAISE =
  "Raise each range the refresh moved in every other package.json that declares it, so the repository keeps one range per package";
export const RELOCK =
  "Lock each nested workspace whose lockfile the root install moved again, so the importers its pnpm-workspace.yaml lists stay";

export const lock = (
  folder: string,
  module: string,
  content = "lockfileVersion: '9.0'\n",
) => ({
  [`${folder}/${module}/pnpm-lock.yaml`]: content,
});

export function installAjs(dir: string, script: string): string {
  const log = join(dir, "node_modules", "ajs.log");
  write(dir, {
    "node_modules/.bin/ajs": `#!/usr/bin/env bash\necho "$*" >> "${log}"\n${script}\n`,
  });
  chmodSync(join(dir, "node_modules/.bin/ajs"), 0o755);
  return log;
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

export function refreshRun(dir: string, projects: string) {
  const update = runStep(refresh, UPDATE, dir, { PROJECTS: projects });
  const describe = runStep(refresh, DESCRIBE, dir, {
    GH_TOKEN: "unused",
    BRANCH,
  });
  const body = join(root, `runner-${runs}`, "module-locks", "body.md");
  return { update, describe, body: existsSync(body) ? readText(body) : "" };
}
