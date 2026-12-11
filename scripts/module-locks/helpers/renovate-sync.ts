import { git, repoFile, write } from "./workflow.ts";

export const renovateSync = repoFile(".github/workflows/ci-renovate-sync.yml");
export const DETECT = "Detect a dependency bump";
export const SYNC = "Run antelopejs-sync and the format script";
export const APPLY = "Apply the sync output";
export const CREDENTIALS = "Require the release app secrets";
export const ALIGN =
  "Align oxfmt and oxlint with the peers of @antelopejs/tooling-configs";
export const INSTALL =
  "Install dependencies, and each nested workspace the root install leaves without node_modules";

export const renovateBranch = (
  dir: string,
  files: Record<string, string>,
): void => {
  git(dir, "checkout", "-qb", "renovate/bump");
  write(dir, files);
  git(dir, "commit", "-qam", "chore(deps): bump");
};
