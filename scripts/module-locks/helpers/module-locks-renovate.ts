import { PRUNE, renovate } from "./module-locks.ts";
import { repository, runStep, git, write } from "./workflow.ts";

export function bump(
  files: Record<string, string>,
  bumped: Record<string, string>,
  recorded: Record<string, string>,
) {
  const dir = repository(files);
  git(dir, "checkout", "-qb", "renovate/antelopejs-modules");
  write(dir, bumped);
  git(dir, "commit", "-qam", "bump");
  write(dir, recorded);
  return { dir, prune: runStep(renovate, PRUNE, dir, { BASE_REF: "main" }) };
}
