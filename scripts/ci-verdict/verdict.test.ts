import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { isList, isObject, isText } from "../ci-metrics/json.ts";
import { pageOf } from "./github.ts";
import { read } from "./helpers/read.ts";
import {
  SHARED_CI_VERDICT_JOB,
  jobsOf,
  parseYaml,
  problemsOf,
  verdictOf,
  type RequiredCheck,
} from "./verdict.ts";

const ciNode = read(".github/workflows/ci-node.yml");
const ciVerdict = read(".github/workflows/ci-verdict.yml");

const CALL =
  "  ci:\n    uses: AntelopeJS/.github/.github/workflows/ci-node.yml@v2\n";
const RENOVATE =
  "  renovate-sync:\n    uses: AntelopeJS/.github/.github/workflows/ci-renovate-sync.yml@v2\n";
const workflow = (...jobs: string[]): string =>
  `on: pull_request\njobs:\n${jobs.join("")}`;
const verdictJob = (needs: string, condition = "${{ !cancelled() }}"): string =>
  `  verdict:\n    needs: ${needs}\n    if: ${condition}\n    runs-on: ubuntu-latest\n`;
const SHARED_VERDICT = "AntelopeJS/.github/.github/workflows/ci-verdict.yml@v2";
const sharedVerdictJob = (
  needs: string,
  forwarded = "${{ toJSON(needs) }}",
): string =>
  `  verdict:\n    needs: ${needs}\n    if: \${{ !cancelled() }}\n    permissions: {}\n    uses: ${SHARED_VERDICT}\n    with:\n      needs: ${forwarded}\n`;
const required = (...contexts: string[]): RequiredCheck[] =>
  contexts.map((context) => ({ context, ruleset: `the ruleset "R" (1)` }));

/** The script of the step named `name` of the job `id` of `workflow`. */
function stepRun(workflow: string, id: string, name: string): string {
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

const runScript = (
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
const results = (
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
const legacy = `jobs:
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

/** The caller example of the README's "The verdict of a caller". */
function readmeExample(): string {
  const readme = read("README.md");
  return (
    /```yaml\n([\s\S]*?)```/.exec(
      readme.slice(readme.indexOf("### The verdict of a caller")),
    )?.[1] ?? ""
  );
}

describe("the verdict of ci-node.yml", () => {
  test("is the check checks, which its gate job reports, and it has no second reporting job", () => {
    assert.equal(
      SHARED_CI_VERDICT_JOB,
      "checks",
      "the check every ruleset requires is ci / checks",
    );
    assert.ok(
      !jobsOf(ciNode).some((job) => job.id === "verdict"),
      "no second reporting job: each is a queue hop on the pool",
    );
  });

  const run = stepRun(
    ciNode,
    "gate",
    "Fail when a job failed, was cancelled or did not run",
  );
  test("its failing step names each job that failed or was cancelled, then the tier and the node and Stress results", () => {
    assert.deepEqual(
      runScript(
        run,
        results({
          windows: "skipped",
          shards: "skipped",
          node: "failure",
          stress: "skipped",
        }),
      ),
      {
        status: 1,
        stdout:
          "node: failure\n::error::Tier fast: node failure, stress skipped.\n",
      },
    );
    assert.deepEqual(
      runScript(
        run,
        results(
          {
            windows: "success",
            shards: "skipped",
            node: "success",
            stress: "cancelled",
          },
          "nightly",
        ),
      ),
      {
        status: 1,
        stdout:
          "stress: cancelled\n::error::Tier nightly: node success, stress cancelled.\n",
      },
    );
    assert.deepEqual(
      runScript(
        run,
        results({
          windows: "skipped",
          shards: "skipped",
          node: "skipped",
          stress: "skipped",
        }),
      ),
      {
        status: 1,
        stdout: "::error::Tier fast: node skipped, stress skipped.\n",
      },
    );
  });
});

/** The default of the input `name` of ci-verdict.yml, as the text GitHub gives the step's `env`. */
function defaultOf(name: string): string {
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

const defaults = () => ({
  REQUIRED: defaultOf("required"),
  DRAFT: defaultOf("draft"),
});

describe("the verdict of a caller", () => {
  const run = stepRun(
    ciVerdict,
    "verdict",
    "Fail when a job failed or was cancelled",
  );
  const verdict = (
    entries: Record<string, string>,
    inputs: Record<string, string> = {},
  ) => runScript(run, results(entries), { ...defaults(), ...inputs });

  test("runs under !cancelled(), so a failed needed job of the caller cannot skip it into a passing required check", () => {
    const [job] = jobsOf(ciVerdict);
    assert.equal(job?.id, "verdict");
    assert.match(job?.condition ?? "", /^\$\{\{\s*!\s*cancelled\(\)\s*\}\}$/);
  });

  test("passes when every job succeeded or was skipped", () => {
    assert.deepEqual(verdict({ ci: "success", "renovate-sync": "skipped" }), {
      status: 0,
      stdout: "",
    });
  });

  test("fails naming each job that failed or was cancelled", () => {
    assert.deepEqual(verdict({ ci: "failure", "renovate-sync": "failure" }), {
      status: 1,
      stdout: "ci: failure\nrenovate-sync: failure\n",
    });
    assert.deepEqual(verdict({ ci: "success", "renovate-sync": "cancelled" }), {
      status: 1,
      stdout: "renovate-sync: cancelled\n",
    });
  });

  test("gives the result of the inline verdict job it replaces, for every combination of results of two jobs", () => {
    const legacyRun = stepRun(
      legacy,
      "verdict",
      "Fail when a job failed or was cancelled",
    );
    const states = ["success", "failure", "cancelled", "skipped"];
    for (const ci of states) {
      for (const sync of states) {
        const needs = results({ ci, "renovate-sync": sync });
        assert.deepEqual(
          runScript(run, needs, defaults()),
          runScript(legacyRun, needs),
          `ci ${ci}, renovate-sync ${sync}`,
        );
      }
    }
  });

  test("requires nothing and is no draft when a caller passes neither input", () => {
    assert.deepEqual(defaults(), { REQUIRED: "[]", DRAFT: "false" });
  });

  describe("with required", () => {
    const required = (...ids: string[]) => ({ REQUIRED: JSON.stringify(ids) });

    test("passes when every required job succeeded", () => {
      assert.deepEqual(
        verdict(
          { select: "success", vitest: "success", e2e: "skipped" },
          required("select", "vitest"),
        ),
        { status: 0, stdout: "" },
      );
    });

    test("fails naming a required job that was skipped", () => {
      assert.deepEqual(
        verdict(
          { select: "success", vitest: "skipped" },
          required("select", "vitest"),
        ),
        {
          status: 1,
          stdout: "vitest: skipped, required to succeed\n",
        },
      );
    });

    test("passes when a job that is not required was skipped", () => {
      assert.deepEqual(
        verdict(
          { select: "success", e2e: "skipped", integration: "skipped" },
          required("select"),
        ),
        { status: 0, stdout: "" },
      );
    });

    test("fails naming a required job that the verdict does not need", () => {
      assert.deepEqual(
        verdict({ select: "success" }, required("select", "vitest")),
        { status: 1, stdout: "vitest: not in needs, required to succeed\n" },
      );
    });

    test("names a required job that failed or was cancelled once", () => {
      assert.deepEqual(
        verdict(
          { select: "failure", vitest: "cancelled", e2e: "skipped" },
          required("select", "vitest", "e2e"),
        ),
        {
          status: 1,
          stdout:
            "select: failure\nvitest: cancelled\ne2e: skipped, required to succeed\n",
        },
      );
    });

    test("still fails a job that is not required when it failed", () => {
      assert.deepEqual(
        verdict({ select: "success", e2e: "failure" }, required("select")),
        { status: 1, stdout: "e2e: failure\n" },
      );
    });

    test("fails on a value that is not a list of job ids", () => {
      for (const value of ['"select"', '{"select":true}', "{"]) {
        assert.equal(
          verdict({ select: "success" }, { REQUIRED: value }).status !== 0,
          true,
          value,
        );
      }
    });
  });

  describe("with draft", () => {
    test("fails when the run is a draft, though every job succeeded", () => {
      assert.deepEqual(verdict({ ci: "success" }, { DRAFT: "true" }), {
        status: 1,
        stdout: "draft: the tier is draft\n",
      });
    });

    test("lists the jobs that failed before the draft", () => {
      assert.deepEqual(verdict({ ci: "failure" }, { DRAFT: "true" }), {
        status: 1,
        stdout: "ci: failure\ndraft: the tier is draft\n",
      });
    });

    test("passes when the run is not a draft", () => {
      assert.deepEqual(verdict({ ci: "success" }, { DRAFT: "false" }), {
        status: 0,
        stdout: "",
      });
    });
  });
});

describe("a repository's conformance", () => {
  test("a ci.yml that is one ci-node.yml call conforms when its rulesets require ci / checks alone", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL),
        required: required("ci / checks"),
      }),
      [],
    );
  });

  test("a job beside the ci-node.yml call needs a verdict job of the repository", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE),
        required: required("verdict"),
      }),
      [
        "ci.yml is not a single ci-node.yml call (jobs ci, renovate-sync) and has no verdict job",
      ],
    );
  });

  test("a verdict job conforms when it needs every other job and runs with if: ${{ !cancelled() }}", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, verdictJob("[ci, renovate-sync]")),
        required: required("verdict"),
      }),
      [],
    );
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(
          CALL,
          RENOVATE,
          verdictJob("[ci, renovate-sync]", "'!cancelled()'"),
        ),
        required: required("verdict"),
      }),
      [],
    );
  });

  test("a verdict job names each job it does not need", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, verdictJob("ci")),
        required: required("verdict"),
      }),
      ["its verdict job does not need renovate-sync"],
    );
  });

  test("a verdict job that a failed job would skip is reported", () => {
    for (const condition of [
      "${{ success() }}",
      "${{ !cancelled() && github.event_name == 'merge_group' }}",
      "github.event_name != 'push'",
    ]) {
      assert.deepEqual(
        problemsOf({
          name: "x",
          workflow: workflow(
            CALL,
            RENOVATE,
            verdictJob("[ci, renovate-sync]", condition),
          ),
          required: required("verdict"),
        }),
        [
          "its verdict job does not run with if: ${{ !cancelled() }}, so a failed job skips it and the skipped check passes",
        ],
        condition,
      );
    }
  });

  test("a verdict job that runs in a cancelled run is reported, since it waits for a runner only to fail", () => {
    for (const condition of ["${{ always() }}", "always()"]) {
      assert.deepEqual(
        problemsOf({
          name: "x",
          workflow: workflow(
            CALL,
            RENOVATE,
            verdictJob("[ci, renovate-sync]", condition),
          ),
          required: required("verdict"),
        }),
        [
          "its verdict job runs with if: always(), so a cancelled run still waits for a runner to fail it; use if: ${{ !cancelled() }}",
        ],
        condition,
      );
    }
  });

  test("each required check other than the verdict is named, and a verdict no ruleset requires is reported", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL),
        required: required("ci / verdict", "hub-build"),
      }),
      [
        `the ruleset "R" (1) requires ci / verdict, not ci / checks`,
        `the ruleset "R" (1) requires hub-build, not ci / checks`,
        "no ruleset requires ci / checks",
      ],
    );
  });

  test("a verdict job that calls ci-verdict.yml reports verdict / verdict, which the rulesets must require", () => {
    const calling = workflow(
      CALL,
      RENOVATE,
      sharedVerdictJob("[ci, renovate-sync]"),
    );
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: calling,
        required: required("verdict / verdict"),
      }),
      [],
    );
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: calling,
        required: required("verdict"),
      }),
      [
        `the ruleset "R" (1) requires verdict, not verdict / verdict`,
        "no ruleset requires verdict / verdict",
      ],
    );
  });

  test("a verdict job that calls ci-verdict.yml is held to the needs and condition rules, and must forward ${{ toJSON(needs) }}", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, sharedVerdictJob("ci")),
        required: required("verdict / verdict"),
      }),
      ["its verdict job does not need renovate-sync"],
    );
    for (const forwarded of ["${{ toJSON(needs.ci) }}", "[]", "${{ needs }}"]) {
      assert.deepEqual(
        problemsOf({
          name: "x",
          workflow: workflow(
            CALL,
            RENOVATE,
            sharedVerdictJob("[ci, renovate-sync]", forwarded),
          ),
          required: required("verdict / verdict"),
        }),
        [
          "its verdict job does not forward with: needs: ${{ toJSON(needs) }}, so ci-verdict.yml cannot read the results of the jobs it gates",
        ],
        forwarded,
      );
    }
  });

  test("the inline verdict job of a caller still conforms while repositories migrate", () => {
    assert.equal(verdictOf(jobsOf(legacy)).check, "verdict");
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, verdictJob("[ci, renovate-sync]")),
        required: required("verdict"),
      }),
      [],
    );
  });

  test("the caller example of the README conforms", () => {
    assert.deepEqual(verdictOf(jobsOf(readmeExample())), {
      check: "verdict / verdict",
      problems: [],
    });
  });
});

describe("the GraphQL answer", () => {
  const rule = (type: string, contexts: string[]) => ({
    type,
    repositoryRuleset: { name: "Required CI", databaseId: 7 },
    parameters:
      type === "REQUIRED_STATUS_CHECKS"
        ? { requiredStatusChecks: contexts.map((context) => ({ context })) }
        : {},
  });
  const answer = (hasNextPage: boolean) => ({
    data: {
      organization: {
        repositories: {
          pageInfo: { hasNextPage, endCursor: "cursor" },
          nodes: [
            {
              name: "api",
              workflow: { text: "jobs: {}" },
              defaultBranchRef: {
                rules: {
                  nodes: [
                    rule("MERGE_QUEUE", []),
                    rule("REQUIRED_STATUS_CHECKS", [
                      "ci / checks",
                      "hub-build",
                    ]),
                  ],
                },
              },
            },
            {
              name: "infra",
              workflow: null,
              defaultBranchRef: {
                rules: { nodes: [rule("REQUIRED_STATUS_CHECKS", ["schema"])] },
              },
            },
          ],
        },
      },
    },
  });

  test("keeps the repositories with a ci.yml and the checks their default branch requires", () => {
    assert.deepEqual(pageOf(answer(false)), {
      repositories: [
        {
          name: "api",
          workflow: "jobs: {}",
          required: [
            {
              context: "ci / checks",
              ruleset: `the ruleset "Required CI" (7)`,
            },
            { context: "hub-build", ruleset: `the ruleset "Required CI" (7)` },
          ],
        },
      ],
      next: undefined,
    });
    assert.equal(pageOf(answer(true)).next, "cursor");
  });

  test("fails on an answer with errors", () => {
    assert.throws(() => pageOf({ errors: [{ message: "denied" }] }), /denied/);
  });
});
