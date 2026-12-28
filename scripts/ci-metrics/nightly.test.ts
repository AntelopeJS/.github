import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dataset,
  day,
  failing,
  job,
  nightly,
  repo,
} from "./helpers/nightly.ts";
import {
  failedLatest,
  formatNightlyMarkdown,
  nightlyReport,
  rangeKey,
  type Nightly,
  type NightlyDataset,
  type NightlyJob,
} from "./nightly.ts";

test("a reproduced failure whose commits all passed the merge queue is missed, once per streak", () => {
  const result = nightlyReport(
    dataset(
      repo(
        [
          nightly(16, "a"),
          nightly(17, "c", failing()),
          nightly(18, "d", failing()),
        ],
        {
          queue: { b: "success", c: "success", d: "success" },
          commits: {
            [rangeKey("a", "c")]: ["b", "c"],
            [rangeKey("a", "d")]: ["b", "c", "d"],
          },
        },
      ),
    ),
  );
  assert.deepEqual(
    result.failures.map((failure) => [
      failure.job,
      failure.reproducedBy,
      failure.verdict,
    ]),
    [
      ["ci / Test 24", "next-nightly", "missed"],
      ["ci / Test 24", null, "pending"],
    ],
  );
  assert.equal(result.counts.missed, 1);
  assert.equal(result.counts.pending, 0);
  assert.equal(result.repos[0].counts.missed, 1);
});

test("a commit with no passing queue run makes the failure unqueued", () => {
  const rerun = job("ci / Test 24", "failure", { attempt: 2 });
  const result = nightlyReport(
    dataset(
      repo([nightly(16, "a"), nightly(17, "c", [...failing(), rerun])], {
        queue: { b: "success" },
        commits: { [rangeKey("a", "c")]: ["b", "c"] },
      }),
    ),
  );
  const [failure] = result.failures;
  assert.equal(failure.reproducedBy, "rerun");
  assert.equal(failure.verdict, "unqueued");
  assert.deepEqual(failure.commits, [
    { sha: "b", queue: "passed" },
    { sha: "c", queue: "none" },
  ]);
});

test("a failure neither a re-run nor the next nightly repeats is a flake, and pending before the next nightly", () => {
  const rerun = job("ci / Test 24", "success", { attempt: 2 });
  const flaky = nightlyReport(
    dataset(
      repo([
        nightly(16, "a"),
        nightly(17, "a", [...failing(), rerun]),
        nightly(18, "a"),
      ]),
    ),
  );
  assert.deepEqual(
    flaky.failures.map((failure) => failure.verdict),
    ["flake"],
  );
  const pending = nightlyReport(
    dataset(repo([nightly(16, "a"), nightly(17, "a", [...failing(), rerun])])),
  );
  assert.deepEqual(
    pending.failures.map((failure) => failure.verdict),
    ["pending"],
  );
});

test("a weekly job's failure waits for the next Sunday nightly, and its baseline is the last Sunday that passed it", () => {
  const windows = "ci / Node 24 on Windows";
  const stress = "ci / Stress";
  const sundayFailure = (): NightlyJob[] => [
    job("ci / Node 24", "success"),
    job(windows, "failure"),
    job(stress, "failure"),
    job("ci / checks", "failure"),
  ];
  const weeknightFailure = (): NightlyJob[] => [
    job("ci / Test 24", "failure"),
    job(stress, "skipped"),
    job("ci / checks", "failure"),
  ];
  const week = (...later: Nightly[]): NightlyDataset => ({
    org: "AntelopeJS",
    to: day(28),
    days: 30,
    repos: [
      repo(
        [
          nightly(8, "a"),
          nightly(14, "b"),
          nightly(15, "c", sundayFailure()),
          nightly(16, "d"),
          nightly(18, "e", weeknightFailure()),
          ...later,
        ],
        {
          queue: { b: "success", c: "success" },
          commits: { [rangeKey("a", "c")]: ["b", "c"] },
        },
      ),
    ],
  });
  const weekly = (dataset: NightlyDataset) =>
    nightlyReport(dataset)
      .failures.filter((failure) => failure.job !== "ci / Test 24")
      .map((failure) => [
        failure.job,
        failure.baseline?.sha,
        failure.reproducedBy,
        failure.verdict,
      ]);

  assert.deepEqual(
    weekly(week()),
    [
      [windows, "a", null, "pending"],
      [stress, "a", null, "pending"],
    ],
    "the weeknights after it ran neither job",
  );
  assert.deepEqual(
    weekly(week(nightly(22, "f"))),
    [
      [windows, "a", null, "flake"],
      [stress, "a", null, "flake"],
    ],
    "the next Sunday passed both",
  );
  assert.deepEqual(
    weekly(week(nightly(22, "f", sundayFailure()))),
    [
      [windows, "a", "next-nightly", "missed"],
      [stress, "a", "next-nightly", "missed"],
      [windows, "a", null, "pending"],
      [stress, "a", null, "pending"],
    ],
    "the next Sunday failed both again",
  );
});

test("a reproduced failure on the baseline's commit has no new commit, and one with no passing nightly before it no baseline", () => {
  const same = nightlyReport(
    dataset(
      repo([
        nightly(16, "a"),
        nightly(17, "a", failing()),
        nightly(18, "a", failing()),
      ]),
    ),
  );
  assert.equal(same.failures[0].verdict, "no-new-commit");
  const none = nightlyReport(
    dataset(repo([nightly(17, "a", failing()), nightly(18, "b", failing())])),
  );
  assert.equal(none.failures[0].verdict, "no-baseline");
  assert.equal(none.counts["no-baseline"], 1);
});

test("a job no runner took, a failed setup step and a network or billing annotation are infra failures", () => {
  const unstarted = job("ci / Node 24", "failure", {
    started: false,
    failedStep: null,
  });
  const setup = job("ci / Test 22", "failure", { failedStep: "Set up job" });
  const network = job("ci / Stress", "failure");
  const real = job("ci / Test 24", "failure");
  const result = nightlyReport(
    dataset(
      repo(
        [
          nightly(16, "a"),
          nightly(17, "b", [unstarted, setup, network, real]),
          nightly(18, "b", [real]),
        ],
        {
          annotations: {
            [String(network.id)]: [
              "npm ERR! network request to https://registry.npmjs.org failed, reason: ETIMEDOUT",
            ],
          },
        },
      ),
    ),
  );
  assert.deepEqual(
    result.failures
      .filter((failure) => failure.nightly.id === 1017)
      .map((failure) => [failure.job, failure.kind]),
    [
      ["ci / Node 24", "infra"],
      ["ci / Test 22", "infra"],
      ["ci / Stress", "infra"],
      ["ci / Test 24", "test"],
    ],
  );
  assert.equal(result.counts.infra, 3);
});

test("a test failure after an infra failure on the same baseline counts on its own", () => {
  const result = nightlyReport(
    dataset(
      repo(
        [
          nightly(16, "a"),
          nightly(17, "b", [
            job("ci / Test 24", "failure", {
              started: false,
              failedStep: null,
            }),
          ]),
          nightly(18, "c", failing()),
          nightly(19, "c", failing()),
        ],
        {
          queue: { b: "success", c: "success" },
          commits: { [rangeKey("a", "c")]: ["b", "c"] },
        },
      ),
    ),
  );
  assert.equal(result.counts.infra, 1);
  assert.equal(result.counts.missed, 1);
});

test("the checks and ubuntu gates count only when no other job failed", () => {
  const gates = nightlyReport(
    dataset(
      repo([
        nightly(16, "a"),
        nightly(17, "b", [
          job("ci / checks", "failure"),
          job("ubuntu", "failure"),
        ]),
      ]),
    ),
  );
  assert.deepEqual(
    gates.failures.map((failure) => failure.job),
    ["ci / checks", "ubuntu"],
  );
  const behind = nightlyReport(
    dataset(
      repo([
        nightly(16, "a"),
        nightly(17, "b", [job("e2e (1)", "failure"), job("ubuntu", "failure")]),
      ]),
    ),
  );
  assert.deepEqual(
    behind.failures.map((failure) => failure.job),
    ["e2e (1)"],
  );
});

test("the verdict of a caller is a gate too, inline or through ci-verdict.yml", () => {
  for (const verdict of ["verdict", "verdict / verdict"]) {
    const { failures } = nightlyReport(
      dataset(
        repo([
          nightly(16, "a"),
          nightly(17, "b", [
            job("e2e (1)", "failure"),
            job(verdict, "failure"),
          ]),
        ]),
      ),
    );
    assert.deepEqual(
      failures.map((failure) => failure.job),
      ["e2e (1)"],
    );
  }
});

test("a latest nightly that was cancelled or never started is red, not passed", () => {
  for (const conclusion of ["cancelled", "startup_failure"]) {
    const result = nightlyReport(
      dataset(
        repo([nightly(16, "a"), { ...nightly(17, "b"), conclusion, jobs: [] }]),
      ),
    );
    assert.deepEqual(
      failedLatest(result).map((red) => red.repo),
      ["dms"],
      conclusion,
    );
    assert.equal(result.repos[0].failedNightlies, 1, conclusion);
  }
});

test("nightlies before the window are baselines only", () => {
  const result = nightlyReport({
    ...dataset(
      repo([
        nightly(1, "a"),
        nightly(2, "b", failing()),
        nightly(17, "c", failing()),
      ]),
    ),
    days: 5,
  });
  assert.deepEqual(
    result.failures.map((failure) => failure.nightly.id),
    [1017],
  );
  assert.equal(result.repos[0].nightlies, 1);
  assert.deepEqual(result.failures[0].baseline, { id: 1001, sha: "a" });
});

test("the Markdown report counts per repository and organization-wide, and details the latest nightly", () => {
  const markdown = formatNightlyMarkdown(
    nightlyReport(
      dataset(
        repo(
          [
            nightly(16, "a"),
            nightly(17, "b", failing()),
            nightly(18, "b", failing()),
          ],
          { annotations: {} },
        ),
        { ...repo([nightly(18, "e")]), repo: "redis" },
      ),
    ),
  );
  assert.match(
    markdown,
    /^# Nightly failures the merge queue missed, 2026-10-21\.\.2026-11-20 \(30 d\)$/m,
  );
  assert.match(markdown, /^Missed by the queue: \*\*0\*\* in 2 repositories/m);
  assert.match(
    markdown,
    /^\| dms \| 3 \| 2 \| 0 \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \|$/m,
  );
  assert.match(
    markdown,
    /^\| \*\*org\*\* \| 4 \| 2 \| 0 \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \|$/m,
  );
  assert.match(markdown, /^### dms: \[2026-11-18 02:25\]/m);
  assert.match(
    markdown,
    /^- `ci \/ Test 24`, test, not reproduced: \*\*pending\*\*\. no commit since a/m,
  );
  assert.doesNotMatch(markdown, /### redis/);
});

test("a job or test name with backticks stays inside its code span, on one line", () => {
  const broken = job("ci / `[build](https://example.com)`", "failure");
  const markdown = formatNightlyMarkdown(
    nightlyReport(
      dataset(
        repo([nightly(16, "a"), nightly(17, "b", [broken])], {
          annotations: {
            [String(broken.id)]: [
              "src/a.test.ts > reads `[x](https://example.com)`",
            ],
          },
        }),
      ),
    ),
  );
  const line = markdown.split("\n").find((text) => text.startsWith("- `ci /"));
  assert.match(
    line ?? "",
    /^- `ci \/ '\[build\]\(https:\/\/example\.com\)'`, /,
  );
  assert.match(line ?? "", /; `[^`]*'\[x\]\(https:\/\/example\.com\)'`$/);
});
