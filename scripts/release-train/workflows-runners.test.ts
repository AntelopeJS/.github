import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse } from "yaml";
import { listDirectory } from "./helpers/read.ts";
import { isJsonObject, isString, readJson } from "./json.ts";
import type { JsonObject } from "./json.ts";
import { evaluate, workflowText } from "./workflows-helpers.ts";

const blacksmith = {
  linux: "blacksmith-2vcpu-ubuntu-2404",
  windows: "blacksmith-2vcpu-windows-2025",
};
const hosted = { linux: "ubuntu-latest", windows: "windows-latest" };
/** The jobs that only read the results or inputs of a run, with no checkout: a public caller runs them on GitHub's one-CPU runner, which starts sooner. */
const slim = new Set([
  "ci-node.yml shards",
  "ci-node.yml gate",
  "ci-verdict.yml verdict",
  "checks.yml checks",
  "checks.yml ci",
]);
const publicLinux = (file: string, job: string): string =>
  slim.has(`${file} ${job}`) ? "ubuntu-slim" : hosted.linux;
const payload = "github.event.repository.visibility";
/** A schedule payload carries no repository, so a ci-node job that waits for eligibility also reads the visibility that job read through the API. */
const payloadOrApi = `(${payload} || needs.eligibility.outputs.visibility)`;
/** ci-node.yml alone sends a private caller to Blacksmith only when its owner has the app; any other owner would queue forever. */
const owners =
  "(github.repository_owner == 'AntelopeJS' || github.repository_owner == 'Altab-S-R-L')";
const linux = (visibility: string, file: string, job: string): string =>
  `vars.RUNNER_CI || (${visibility} == 'public' && '${publicLinux(file, job)}' || vars.RUNNER_CI_PRIVATE || ${file === "ci-node.yml" ? `(${owners} && '${blacksmith.linux}' || '${hosted.linux}')` : `'${blacksmith.linux}'`})`;
const windows = (visibility: string): string =>
  `vars.RUNNER_CI_WINDOWS || (${visibility} == 'public' && '${hosted.windows}' || (${owners} && '${blacksmith.windows}' || '${hosted.windows}'))`;

/** One job of one workflow. */
interface Job {
  file: string;
  job: string;
  runsOn: string;
  readsEligibility: boolean;
}

/** The `runs-on` a job must carry: one expression, its visibility source picked by whether the job waits for ci-node's eligibility job. */
function pinned({ file, job, readsEligibility }: Job): string {
  const visibility = readsEligibility ? payloadOrApi : payload;
  if (file === "ci-node.yml" && job === "node")
    return `\${{ matrix.os == '${hosted.windows}' && (${windows(visibility)}) || (${linux(visibility, file, job)}) }}`;
  if (file === "release-npm.yml" && job === "release")
    return `\${{ ${payload} != 'public' && (vars.RUNNER_CI || vars.RUNNER_CI_PRIVATE || '${blacksmith.linux}') || '${hosted.linux}' }}`;
  return `\${{ ${linux(visibility, file, job)} }}`;
}

const workflows = listDirectory(
  new URL("../../.github/workflows/", import.meta.url),
).filter((file) => /\.ya?ml$/.test(file));

const jobs: Job[] = workflows.flatMap((file) => {
  const workflow = readJson(JSON.stringify(parse(workflowText(file))));
  assert.ok(
    isJsonObject(workflow) && isJsonObject(workflow.jobs),
    `${file} has no jobs`,
  );
  return Object.entries(workflow.jobs).flatMap(([job, body]): Job[] => {
    if (!isJsonObject(body) || body["runs-on"] === undefined) return [];
    const runsOn = body["runs-on"];
    assert.ok(isString(runsOn), `${file} ${job}: runs-on is not one label`);
    const needs = body.needs;
    const readsEligibility =
      file === "ci-node.yml" &&
      (needs === "eligibility" ||
        (Array.isArray(needs) && needs.includes("eligibility")));
    return [{ file, job, runsOn, readsEligibility }];
  });
});

const visibilities = ["public", "private", "internal", undefined] as const;
const systems = [hosted.linux, hosted.windows] as const;

/** One job's `runs-on` evaluated in one context. */
interface Resolution {
  job: Job;
  visibility: (typeof visibilities)[number];
  api: (typeof visibilities)[number];
  os: (typeof systems)[number];
  label: string;
}

function resolve(vars: JsonObject, owner = "AntelopeJS"): Resolution[] {
  return jobs.flatMap((job) =>
    visibilities.flatMap((visibility) =>
      visibilities.flatMap((api) =>
        systems.map((os) => {
          const scope = {
            vars,
            matrix: { os },
            github: {
              repository_owner: owner,
              event: { repository: { visibility } },
            },
            needs: { eligibility: { outputs: { visibility: api ?? "" } } },
          };
          const label = evaluate(job.runsOn, scope);
          assert.ok(
            isString(label) && label !== "",
            `${job.file} ${job.job}: runs-on resolves to ${JSON.stringify(label)}`,
          );
          return { job, visibility, api, os, label };
        }),
      ),
    ),
  );
}

const where = ({ job, visibility, api, os }: Resolution): string =>
  `${job.file} ${job.job} (payload ${visibility ?? "absent"}, API ${api ?? "absent"}, ${os})`;
const isWindowsLeg = ({ job, os }: Resolution): boolean =>
  job.file === "ci-node.yml" && job.job === "node" && os === hosted.windows;
/** The runner of a public caller for this resolution. */
const publicRunner = (resolution: Resolution): string =>
  isWindowsLeg(resolution)
    ? hosted.windows
    : publicLinux(resolution.job.file, resolution.job.job);
const isRelease = ({ job }: Resolution): boolean =>
  job.file === "release-npm.yml" && job.job === "release";

/** The visibility the job reads: the payload's, else the API's where the job waits for eligibility. */
const visibilityRead = (
  resolution: Resolution,
): (typeof visibilities)[number] =>
  resolution.visibility ??
  (resolution.job.readsEligibility && !isRelease(resolution)
    ? resolution.api
    : undefined);

const unset: JsonObject[] = [
  {},
  { RUNNER_CI: "", RUNNER_CI_PRIVATE: "", RUNNER_CI_WINDOWS: "" },
];

describe("runners, the pinned expression and public callers", () => {
  test("every runs-on of every workflow is the one pinned expression", () => {
    for (const job of jobs)
      assert.equal(job.runsOn, pinned(job), `${job.file} ${job.job}`);
  });

  test("with no variable set, a public caller runs on GitHub's runners and any other caller, or one whose visibility no source carries, on Blacksmith", () => {
    for (const vars of unset) {
      for (const resolution of resolve(vars)) {
        const system = isWindowsLeg(resolution) ? "windows" : "linux";
        assert.equal(
          resolution.label,
          visibilityRead(resolution) === "public"
            ? publicRunner(resolution)
            : blacksmith[system],
          where(resolution),
        );
      }
    }
  });

  test("a private caller of another owner, with no variable, runs every ci-node job on GitHub's runners, and an Altab-S-R-L caller on Blacksmith", () => {
    for (const resolution of resolve({}, "someone-else")) {
      if (resolution.job.file !== "ci-node.yml") continue;
      const system = isWindowsLeg(resolution) ? "windows" : "linux";
      assert.equal(
        resolution.label,
        visibilityRead(resolution) === "public"
          ? publicRunner(resolution)
          : hosted[system],
        where(resolution),
      );
    }
    const altab = resolve({}, "Altab-S-R-L").filter(
      ({ job, visibility }) =>
        job.file === "ci-node.yml" && visibility === "private",
    );
    assert.ok(altab.length > 0);
    for (const resolution of altab)
      assert.equal(
        resolution.label,
        blacksmith[isWindowsLeg(resolution) ? "windows" : "linux"],
        where(resolution),
      );
  });

  test("a schedule run of a public caller, whose payload carries no repository, runs the ci-node jobs that wait for eligibility on GitHub's runners", () => {
    const waiting = jobs
      .filter((job) => job.readsEligibility)
      .map((job) => job.job);
    assert.deepEqual(waiting, [
      "node",
      "stress",
      "formal",
      "e2e",
      "e2e-report",
      "gate",
    ]);
    for (const resolution of resolve({})) {
      if (
        !resolution.job.readsEligibility ||
        resolution.visibility !== undefined ||
        resolution.api !== "public"
      )
        continue;
      assert.equal(
        resolution.label,
        publicRunner(resolution),
        where(resolution),
      );
    }
  });

  test("a set RUNNER_CI moves every Linux job, over RUNNER_CI_PRIVATE, and RUNNER_CI_WINDOWS the Windows legs, whatever the visibility, but a public npm release", () => {
    const vars = {
      RUNNER_CI: "other",
      RUNNER_CI_PRIVATE: "antelope-private",
      RUNNER_CI_WINDOWS: "other-windows",
    };
    for (const resolution of resolve(vars)) {
      if (isRelease(resolution) && resolution.visibility === "public")
        assert.equal(
          resolution.label,
          hosted.linux,
          `${where(resolution)}: npm trusted publishing refuses self-hosted runners`,
        );
      else
        assert.equal(
          resolution.label,
          isWindowsLeg(resolution) ? vars.RUNNER_CI_WINDOWS : vars.RUNNER_CI,
          where(resolution),
        );
    }
  });
});

describe("runners, variables and locale", () => {
  test("a set RUNNER_CI_PRIVATE moves every Linux job of a private, internal or visibility-less caller, and the private npm release, off Blacksmith, and leaves public callers and the Windows legs alone", () => {
    const vars = { RUNNER_CI_PRIVATE: "antelope-private" };
    const baseline = resolve({});
    const resolved = resolve(vars);
    resolved.forEach((resolution, index) => {
      const base = baseline[index];
      const moved =
        !isWindowsLeg(resolution) && base.label === blacksmith.linux;
      assert.equal(
        resolution.label,
        moved ? vars.RUNNER_CI_PRIVATE : base.label,
        where(resolution),
      );
    });
    const movedWhere = (
      matches: (resolution: Resolution) => boolean,
    ): boolean =>
      resolved.some(
        (resolution) =>
          matches(resolution) && resolution.label === vars.RUNNER_CI_PRIVATE,
      );
    assert.ok(
      movedWhere(({ visibility }) => visibility === "private"),
      "some private job moved",
    );
    assert.ok(
      movedWhere(({ visibility }) => visibility === undefined),
      "some visibility-less job moved",
    );
    assert.ok(
      movedWhere(
        (resolution) =>
          isRelease(resolution) && resolution.visibility === "private",
      ),
      "the private npm release moved",
    );
  });

  test("every job that runs repository code exports the UTF-8 locale and a TERM that is not dumb, as GitHub's hosted runners do, but on Windows", () => {
    const jobs: [string, string][] = [
      ["ci-node.yml", "node"],
      ["ci-node.yml", "stress"],
      ["ci-node.yml", "formal"],
      ["release-npm.yml", "release"],
      ["module-locks-refresh.yml", "refresh"],
    ];
    const expected = { LANG: "C.UTF-8", TERM: "xterm-256color" };
    for (const [file, job] of jobs) {
      const workflow = readJson(JSON.stringify(parse(workflowText(file))));
      assert.ok(
        isJsonObject(workflow) &&
          isJsonObject(workflow.jobs) &&
          isJsonObject(workflow.jobs[job]),
        `${file} has no job ${job}`,
      );
      const env = workflow.jobs[job].env;
      if (file === "ci-node.yml" && job === "node") {
        assert.ok(
          !isJsonObject(env) || (!("LANG" in env) && !("TERM" in env)),
          "the node job env must not set LANG or TERM, which would blank them on Windows",
        );
        const steps = workflow.jobs[job].steps;
        assert.ok(Array.isArray(steps));
        const step = steps.find(
          (candidate) =>
            isJsonObject(candidate) &&
            isString(candidate.run) &&
            candidate.run.includes("GITHUB_ENV") &&
            candidate.run.includes("TERM="),
        );
        assert.ok(
          isJsonObject(step) && step.if === "runner.os == 'Linux'",
          "the node job exports LANG and TERM to GITHUB_ENV on Linux only",
        );
        const run = isString(step.run) ? step.run : "";
        for (const [name, value] of Object.entries(expected))
          assert.ok(run.includes(`${name}=${value}`), `${name} on Linux`);
        continue;
      }
      assert.ok(isJsonObject(env), `${file} ${job} has no env`);
      for (const [name, value] of Object.entries(expected)) {
        const raw: unknown = env[name];
        assert.ok(isString(raw), `${file} ${job} sets no ${name}`);
        const at = (os: string): ReturnType<typeof evaluate> =>
          raw.startsWith("${{")
            ? evaluate(raw, { vars: {}, matrix: { os } })
            : raw;
        assert.equal(at("ubuntu-latest"), value, `${file} ${job} ${name}`);
      }
    }
  });
});
