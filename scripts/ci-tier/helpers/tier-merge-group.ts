import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkout, root } from "./harness.ts";
import { readText } from "../../release-train/helpers/read.ts";

export const HEAD = "1111111111111111111111111111111111111111";
export const NEWER = "2222222222222222222222222222222222222222";
export const REF = "refs/heads/gh-readonly-queue/main/pr-1-abc";
export const MATCHING_REFS = String.raw`api repos/AntelopeJS/example/git/matching-refs/heads/gh-readonly-queue/main/pr-1-abc --jq .[] | "\(.ref) \(.object.sha)" token=token`;
export const COMPARE = `api repos/AntelopeJS/example/compare/main...${HEAD} --jq .status token=token`;
let groups = 0;
export const group = (answers: Record<string, string>) => {
  groups += 1;
  const { cwd, base } = checkout(`dropped-${groups}`, ["src/index.ts"]);
  const log = join(root, `dropped-${groups}.log`);
  writeFileSync(log, "");
  const env = { FAKE_GH_LOG: log, ...answers };
  const calls = (): string[] => readText(log).split("\n").filter(Boolean);
  return { cwd, base, env, calls };
};
