import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { Json } from "../../ci-metrics/json.ts";
import { readText } from "./read.ts";

export const scratch = mkdtempSync(join(tmpdir(), "renovate-sweep-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
writeFileSync(
  join(scratch, "gh"),
  `#!/usr/bin/env bash
echo "gh $1 $2" >> "$GH_LOG"
case "$1 $2" in
  "api graphql") cat "$GH_ANSWER" ;;
  "api repos/AntelopeJS/web/compare/"*) printf '<!DOCTYPE html>\n<html><body>Unicorn!</body></html>\n' ;;
  "api repos/AntelopeJS/interface-stripe/compare/"*) echo '{"behind_by":1}' ;;
  "api repos/AntelopeJS/mongodb/compare/"*) echo '{"behind_by":0}' ;;
  "api repos/"*"/compare/"*) echo "HTTP 404: Not Found" >&2; exit 1 ;;
  *) exit 0 ;;
esac
`,
);
chmodSync(join(scratch, "gh"), 0o755);

export interface Sweep {
  status: number | null;
  stdout: string;
  calls: string[];
}

let sweeps = 0;

/** Runs the sweep, with `--dry-run` unless `live`, against a `gh` whose GraphQL answer is `answer`, as GitHub's text. */
export function sweep(answer: string, live = false): Sweep {
  sweeps++;
  const file = join(scratch, `answer-${sweeps}`);
  const log = join(scratch, `gh-${sweeps}.log`);
  writeFileSync(file, answer);
  const main = new URL("../renovate-sweep-main.ts", import.meta.url).pathname;
  const result = spawnSync(
    process.execPath,
    [main, "AntelopeJS", ...(live ? [] : ["--dry-run"])],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${scratch}:${process.env.PATH}`,
        GH_ANSWER: file,
        GH_LOG: log,
      },
    },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    calls: existsSync(log) ? readText(log).trimEnd().split("\n") : [],
  };
}

export const page = (...nodes: Json[]): string =>
  JSON.stringify({
    data: {
      search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
    },
  });

/** A search page of `nodes` that also carries GraphQL `errors`. */
export const answer = (nodes: Json[], errors: Json[]): string =>
  JSON.stringify({
    data: {
      search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
    },
    errors,
  });

/** The error GitHub answers for node `index` when the token may not read its check rollup, or of another `type`. */
export const hiddenRollup = (index: number, type = "FORBIDDEN"): Json => ({
  type,
  path: [
    "search",
    "nodes",
    index,
    "commits",
    "nodes",
    0,
    "commit",
    "statusCheckRollup",
  ],
  message: "Resource not accessible by integration",
});
