import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkout, git, leg, pullRequest } from "./harness.ts";

export const BOT =
  "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>";
export const LOCKS =
  "build(deps): record the module locks of the bumped modules";
export const PASSED =
  "Checks-Passed: https://github.com/AntelopeJS/example/actions/runs/41";

export interface LockCommit {
  author?: string;
  message?: string[];
  files?: string[];
}

export const lockCommit = (
  name: string,
  {
    author = BOT,
    message = [LOCKS, PASSED],
    files = ["antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml"],
  }: LockCommit,
  head = "renovate/antelopejs-api",
  headRepository = "AntelopeJS/example",
) => {
  const { cwd, base } = checkout(name, ["package.json"]);
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), "lockfileVersion: '9.0'\n");
  }
  git(cwd, "add", "--all");
  git(
    cwd,
    "commit",
    "--quiet",
    `--author=${author}`,
    ...message.flatMap((paragraph) => ["-m", paragraph]),
  );
  const github = {
    ...pullRequest("main", head)(base),
    "github.event.pull_request.head.sha": git(cwd, "rev-parse", "HEAD"),
    "github.event.pull_request.head.repo.full_name": headRepository,
  };
  return { cwd, base, github };
};
export const tierOf = (...args: Parameters<typeof lockCommit>): string => {
  const { cwd, github } = lockCommit(...args);
  return leg(github, {}, "all", cwd).tier;
};
