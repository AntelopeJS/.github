import assert from "node:assert/strict";
import { test } from "node:test";
import { dataset, job, nightly, repo } from "./helpers/nightly.ts";
import { isObject, parseJson } from "./json.ts";
import {
  findNightlyIssue,
  formatNightlyIssue,
  issueApi,
  nightlyIssueTitle,
  parseOpenIssue,
  planNightlyIssue,
  syncNightlyIssue,
  type OpenIssue,
} from "./nightly-issue.ts";
import { nightlyReport } from "./nightly.ts";

const runUrl = "https://github.com/AntelopeJS/.github/actions/runs/7";

const redReport = () =>
  nightlyReport(
    dataset(
      repo([
        nightly(16, "a"),
        nightly(17, "b", [job("ci / Test 24", "failure")]),
        nightly(18, "c", [
          job("ci / Test 24", "failure"),
          job("e2e (2)", "failure"),
        ]),
      ]),
      repo([nightly(18, "d")], { repo: "redis" }),
    ),
  );
const greenReport = () =>
  nightlyReport(
    dataset(
      repo([nightly(17, "a"), nightly(18, "b")]),
      repo([nightly(18, "c")], { repo: "redis" }),
    ),
  );

const open = (fields: Partial<OpenIssue> = {}): OpenIssue => ({
  number: 12,
  title: nightlyIssueTitle,
  body: "",
  author: "github-actions[bot]",
  isPullRequest: false,
  ...fields,
});

test("a red night lists each red latest nightly with its run and failed jobs, and which also failed the night before", () => {
  const issue = formatNightlyIssue(redReport(), runUrl);
  assert.equal(issue.red, true);
  assert.match(
    issue.body,
    /^\*\*1 of 2\*\* repositories with a merge queue failed their latest nightly, as of 2026-11-20 02:25 UTC\.$/m,
  );
  assert.match(
    issue.body,
    /^\| dms \| \[2026-11-18 02:25 UTC\]\(https:\/\/github\.com\/AntelopeJS\/dms\/actions\/runs\/1018\) \| `ci \/ Test 24`, also the night before<br>`e2e \(2\)` \|$/m,
  );
  assert.doesNotMatch(issue.body, /redis/);
  assert.match(
    issue.body,
    /Report run: https:\/\/github\.com\/AntelopeJS\/\.github\/actions\/runs\/7\./,
  );
  assert.match(issue.body, /cannot read the private and internal ones/);
  assert.ok(issue.body.includes(issue.table));
  assert.ok(issue.comment.includes(issue.table));
});

test("a job name comes out as a code span, so the issue mentions nobody and keeps its columns", () => {
  const report = nightlyReport(
    dataset(
      repo([nightly(18, "a", [job("e2e @smoke | `shard` 1", "failure")])]),
    ),
  );
  const { body } = formatNightlyIssue(report, runUrl);
  assert.match(body, /`e2e @smoke \\\| 'shard' 1`/);
  assert.doesNotMatch(body.replaceAll(/`[^`]*`/g, ""), /@/);
});

test("a green night says every latest nightly passed and has no table", () => {
  const issue = formatNightlyIssue(greenReport(), runUrl);
  assert.equal(issue.red, false);
  assert.equal(issue.table, "");
  assert.match(
    issue.comment,
    /^Every latest nightly passed as of 2026-11-20 02:25 UTC, in all 2 repositories with a merge queue\. Report run: /,
  );
});

test("the plan does nothing when only the link to the run changed, or when a green night has no issue open", () => {
  const red = formatNightlyIssue(redReport(), runUrl);
  const green = formatNightlyIssue(greenReport(), runUrl);
  assert.deepEqual(
    planNightlyIssue(
      open({ body: red.body.replace(runUrl, "an earlier run") }),
      red,
    ),
    { kind: "none", number: 12 },
  );
  assert.deepEqual(planNightlyIssue(null, green), {
    kind: "none",
    number: null,
  });
});

test("the report's issue is the open one the workflow titled, never a pull request or another author's", () => {
  assert.equal(
    findNightlyIssue([
      open({ isPullRequest: true }),
      open({ author: "someone" }),
      open({ title: "Nightly CI" }),
    ]),
    null,
  );
  assert.equal(
    findNightlyIssue([open({ title: "other" }), open({ number: 40 })])?.number,
    40,
  );
  assert.deepEqual(
    parseOpenIssue({
      number: 3,
      title: "t",
      body: null,
      user: { login: "github-actions[bot]" },
      pull_request: {},
    }),
    {
      number: 3,
      title: "t",
      body: "",
      author: "github-actions[bot]",
      isPullRequest: true,
    },
  );
  assert.equal(parseOpenIssue({ title: "no number" }), null);
});

test("the sync opens the issue, then updates it with a comment, then comments and closes it", async () => {
  const calls: string[] = [];
  let listed: unknown[] = [];
  const fetcher = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const path = String(input).replace(
      "https://api.github.com/repos/AntelopeJS/.github",
      "",
    );
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer test-token");
    const text = await new Response(init?.body).text();
    const sent = text === "" ? null : parseJson(text);
    calls.push(
      `${method} ${path}${isObject(sent) ? ` ${Object.keys(sent).join(",")}` : ""}`,
    );
    if (method === "GET") return Response.json(listed);
    if (method === "POST" && path === "/issues")
      return Response.json({ number: 51 }, { status: 201 });
    return Response.json({}, { status: 200 });
  };
  const api = issueApi("AntelopeJS/.github", "test-token", fetcher);
  const red = formatNightlyIssue(redReport(), runUrl);

  assert.deepEqual(await syncNightlyIssue(api, red), {
    kind: "create",
    number: 51,
  });
  listed = [
    {
      number: 51,
      title: nightlyIssueTitle,
      body: "an older table",
      user: { login: "github-actions[bot]" },
    },
  ];
  assert.deepEqual(await syncNightlyIssue(api, red), {
    kind: "update",
    number: 51,
  });
  listed = [
    {
      number: 51,
      title: nightlyIssueTitle,
      body: red.body,
      user: { login: "github-actions[bot]" },
    },
  ];
  assert.deepEqual(await syncNightlyIssue(api, red), {
    kind: "none",
    number: 51,
  });
  assert.deepEqual(
    await syncNightlyIssue(api, formatNightlyIssue(greenReport(), runUrl)),
    { kind: "close", number: 51 },
  );

  const list =
    "GET /issues?state=open&creator=github-actions%5Bbot%5D&per_page=100&page=1";
  assert.deepEqual(calls, [
    list,
    "POST /issues title,body",
    list,
    "PATCH /issues/51 body",
    "POST /issues/51/comments body",
    list,
    list,
    "POST /issues/51/comments body",
    "PATCH /issues/51 state,state_reason",
  ]);
});

test("an answer that is not a success stops the sync", async () => {
  const fetcher = async (): Promise<Response> =>
    new Response("Resource not accessible by integration", { status: 403 });
  await assert.rejects(
    syncNightlyIssue(
      issueApi("AntelopeJS/.github", "test-token", fetcher),
      formatNightlyIssue(redReport(), runUrl),
    ),
    /GET \/issues\?state=open.*: 403 Resource not accessible by integration/,
  );
});
