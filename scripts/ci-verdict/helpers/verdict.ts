import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { isList, isObject, isText } from "../../ci-metrics/json.ts";
import { read } from "./read.ts";
import { parseYaml, type RequiredCheck } from "../verdict.ts";

export const ciNode = read(".github/workflows/ci-node.yml");
export const ciVerdict = read(".github/workflows/ci-verdict.yml");

export const CALL =
  "  ci:\n    uses: AntelopeJS/.github/.github/workflows/ci-node.yml@v2\n";
export const RENOVATE =
  "  renovate-sync:\n    uses: AntelopeJS/.github/.github/workflows/ci-renovate-sync.yml@v2\n";
export const workflow = (...jobs: string[]): string =>
  `on: pull_request\njobs:\n${jobs.join("")}`;
export const verdictJob = (
  needs: string,
  condition = "${{ !cancelled() }}",
): string =>
  `  verdict:\n    needs: ${needs}\n    if: ${condition}\n    runs-on: ubuntu-latest\n`;
export const SHARED_VERDICT =
  "AntelopeJS/.github/.github/workflows/ci-verdict.yml@v2";
export const sharedVerdictJob = (
  needs: string,
  forwarded = "${{ toJSON(needs) }}",
): string =>
  `  verdict:\n    needs: ${needs}\n    if: \${{ !cancelled() }}\n    permissions: {}\n    uses: ${SHARED_VERDICT}\n    with:\n      needs: ${forwarded}\n`;
export const required = (...contexts: string[]): RequiredCheck[] =>
  contexts.map((context) => ({ context, ruleset: `the ruleset "R" (1)` }));

/** The script of the step named `name` of the job `id` of `workflow`. */
export function stepRun(workflow: string, id: string, name: string): string {
  const parsed = parseYaml(workflow);
  const jobs = isObject(parsed) ? parsed.jobs : undefined;
  const job = isObject(jobs) && Object.hasOwn(jobs, id) ? jobs[id] : undefined;
  const steps = isObject(job) && isList(job.steps) ? job.steps : [];
  const step = steps.find(
    (candidate) => isObject(candidate) && candidate.name === name,
  );
  const run = isObject(step) ? step.run : undefined;
  assert.ok(isText(run), `the ${id} job has a step ${name} that runs a script`);
  return run;
}

export const runScript = (
  run: string,
  needs: Record<string, { result: string; outputs: Record<string, string> }>,
  inputs: Record<string, string> = {},
) => {
  const { status, stdout } = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", run],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs), ...inputs },
    },
  );
  return { status, stdout };
};
export const results = (
  entries: Record<string, string>,
  tier = "fast",
): Record<string, { result: string; outputs: Record<string, string> }> =>
  Object.fromEntries(
    Object.entries(entries).map(([job, result]) => {
      const outputs: Record<string, string> = job === "node" ? { tier } : {};
      return [job, { result, outputs }];
    }),
  );

/** The inline `verdict` job that tooling-configs wrote into each caller's ci.yml before ci-verdict.yml. */
export const legacy = `jobs:
  verdict:
    needs: [ci, renovate-sync]
    if: \${{ !cancelled() }}
    runs-on: \${{ vars.RUNNER_CI || (github.event.repository.visibility == 'public' && 'ubuntu-latest' || 'blacksmith-2vcpu-ubuntu-2404') }}
    timeout-minutes: 5
    permissions: {}
    steps:
      - name: Fail when a job failed or was cancelled
        env:
          NEEDS: \${{ toJSON(needs) }}
        run: |
          failed=$(jq -r 'to_entries[] | select(.value.result == "failure" or .value.result == "cancelled") | "\\(.key): \\(.value.result)"' <<< "$NEEDS")
          if [ -n "$failed" ]; then
            echo "$failed"
            exit 1
          fi
`;

/** Each workflow the README and CONTRIBUTING.md show that calls ci-node.yml. */
export function documentedCallers(): string[] {
  return ["README.md", "CONTRIBUTING.md"].flatMap((file) =>
    [...read(file).matchAll(/```yaml\n([\s\S]*?)```/g)]
      .map(([, example = ""]) => example)
      .filter((example) => /^name: [\s\S]*\/ci-node\.yml@/.test(example)),
  );
}

/** The default of the input `name` of ci-verdict.yml, as the text GitHub gives the step's `env`. */
export function defaultOf(name: string): string {
  const parsed = parseYaml(ciVerdict);
  const on = isObject(parsed) && isObject(parsed.on) ? parsed.on : {};
  const call = isObject(on.workflow_call) ? on.workflow_call : {};
  const inputs = isObject(call.inputs) ? call.inputs : {};
  const input = Object.hasOwn(inputs, name) ? inputs[name] : undefined;
  const value = isObject(input) ? input.default : undefined;
  assert.notEqual(
    value,
    undefined,
    `the input ${name} has a default, so a caller that omits it keeps working`,
  );
  return isText(value) ? value : JSON.stringify(value);
}

export const defaults = () => ({
  REQUIRED: defaultOf("required"),
  DRAFT: defaultOf("draft"),
});

export const verdictRun = stepRun(
  ciVerdict,
  "verdict",
  "Fail when a job failed or was cancelled",
);
export const verdict = (
  entries: Record<string, string>,
  inputs: Record<string, string> = {},
) => runScript(verdictRun, results(entries), { ...defaults(), ...inputs });
