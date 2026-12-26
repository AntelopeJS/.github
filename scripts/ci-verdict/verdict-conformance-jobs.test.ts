import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { isObject, isText } from "../ci-metrics/json.ts";
import { read } from "./helpers/read.ts";
import { parseYaml } from "./verdict.ts";

/** The text of each job of verdict-conformance.yml that runs on `event`. */
function jobsOn(event: string): string[] {
  const workflow = parseYaml(read(".github/workflows/verdict-conformance.yml"));
  assert.ok(isObject(workflow) && isObject(workflow.jobs));
  return Object.values(workflow.jobs)
    .filter((job) => {
      if (!isObject(job) || !isText(job.if)) return true;
      return (
        runInNewContext(job.if, { github: { event_name: event } }) === true
      );
    })
    .map((job) => JSON.stringify(job));
}

describe("verdict-conformance.yml jobs", () => {
  test("a pull request runs the script with the run's own token, and no job of it reads a secret", () => {
    const [job, ...others] = jobsOn("pull_request");

    assert.deepEqual(others, []);
    assert.match(job, /node scripts\/ci-verdict\/main\.ts/);
    assert.match(job, /"GH_TOKEN":"\$\{\{ github\.token \}\}"/);
    assert.match(job, /"permissions":\{"contents":"read"\}/);
    assert.doesNotMatch(job, /secrets|create-github-app-token/);
  });

  test("a scheduled or dispatched run reads the organization with the app's token", () => {
    for (const event of ["schedule", "workflow_dispatch"]) {
      const [job, ...others] = jobsOn(event);

      assert.deepEqual(others, [], event);
      assert.match(
        job,
        /"GH_TOKEN":"\$\{\{ steps\.token\.outputs\.token \}\}"/,
        event,
      );
      assert.match(job, /secrets\.RELEASE_APP_PRIVATE_KEY/, event);
      assert.doesNotMatch(job, /continue-on-error/, event);
    }
  });
});
