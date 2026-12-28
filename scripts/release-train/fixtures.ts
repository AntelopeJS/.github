import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { after } from "node:test";
import { isString, parseObject, type Json } from "./json.ts";
import type { RunResult, System } from "./system.ts";

const root = mkdtempSync(join(tmpdir(), "release-train-"));
const identity = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.com",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
];

let clock = Date.parse("2026-01-01T00:00:00Z") / 1000;

export function git(repository: string, ...args: string[]): string {
  clock += 1;
  const date = `${clock} +0000`;
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const result = spawnSync("git", ["-C", repository, ...identity, ...args], {
    encoding: "utf8",
    env,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

export function commit(
  repository: string,
  message: string,
  files: Record<string, Json>,
  author = "Test",
): string {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repository, file)), { recursive: true });
    writeFileSync(
      join(repository, file),
      isString(content) ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
  git(repository, "add", "--all");
  git(
    repository,
    "commit",
    "--quiet",
    "--allow-empty",
    `--author=${author} <test@example.com>`,
    "-m",
    message,
  );
  return git(repository, "rev-parse", "HEAD");
}

export function repository(
  name: string,
  build: (path: string) => void,
): string {
  const path = join(root, name);
  mkdirSync(path);
  git(path, "init", "--quiet", "--initial-branch=main");
  git(
    path,
    "remote",
    "add",
    "origin",
    `https://github.com/AntelopeJS/${name}.git`,
  );
  build(path);
  git(path, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(
    path,
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/main",
  );
  return path;
}

export function manifest(
  name: string,
  version: string,
  fields: Record<string, Record<string, string>> = {},
) {
  return { name: `@antelopejs/${name}`, version, ...fields };
}

export const pulls: Record<string, unknown[]> = {};
export const commits = { cursor: "", feed: "", later: "" };

export const interfaceDatabase = repository("interface-database", (path) => {
  commit(path, "feat: first", {
    "package.json": manifest("interface-database", "0.4.2", {
      devDependencies: { "@antelopejs/mongodb": "~1.8.6" },
    }),
  });
  git(path, "tag", "v0.4.2");
  commits.cursor = commit(path, "feat(query)!: drop the legacy cursor", {
    "src/index.ts": "export {};\n",
  });
  commit(path, "ci: cache the store", { "ci.txt": "x\n" });
});
export const mongodb = repository("mongodb", (path) => {
  commit(path, "feat: first", { "package.json": manifest("mongodb", "1.8.5") });
  commit(path, "chore(release): v1.8.6", {
    "package.json": manifest("mongodb", "1.8.6"),
  });
  git(path, "tag", "v1.8.6");
  git(path, "checkout", "--quiet", "-b", "feed");
  commits.feed = commit(path, "fix(database): close the change feed", {
    "src/feed.ts": "export {};\n",
  });
  commits.later = commit(path, "fix(database): retry the change feed", {
    "src/retry.ts": "export {};\n",
  });
  git(path, "checkout", "--quiet", "main");
  const squash = commit(path, "fix(database): close the change feed (#7)", {
    "src/feed.ts": "export {};\n",
    "package.json": manifest("mongodb", "1.8.6", {
      dependencies: {
        "@antelopejs/interface-database": `0.4.3-next.12.g${commits.cursor.slice(0, 7)}`,
      },
    }),
  });
  commit(path, "release: v1.8.7-next.0", { "notes.txt": "x\n" });
  pulls["AntelopeJS/mongodb"] = [
    { number: 7, mergeCommit: { oid: squash }, headRefOid: commits.feed },
  ];
});
export const dmsDatabase = repository("dms-database", (path) => {
  commit(path, "feat: first", {
    "package.json": manifest("dms-database", "0.5.3"),
    ".release-it.json": { git: { tagName: "release-${version}" } },
  });
  git(path, "tag", "release-0.5.3");
  git(path, "tag", "v9.9.9");
  commit(path, "chore: pin the mongodb preview", {
    "package.json": manifest("dms-database", "0.5.3", {
      devDependencies: {
        "@antelopejs/mongodb": `1.8.7-next.40.g${commits.feed.slice(0, 7)}`,
      },
    }),
  });
});
export const dms = repository("dms", (path) => {
  commit(path, "feat: first", {
    "package.json": manifest("dms-root", "1.0.0"),
    "packages/automation/package.json": manifest("dms-automation", "0.11.1"),
  });
  git(path, "tag", "v0.11.1");
  commit(path, "feat: root only", { "root.txt": "x\n" });
  commit(path, "perf(automation): faster", {
    "packages/automation/index.ts": "export {};\n",
  });
});

after(() => rmSync(root, { recursive: true, force: true }));

/** Reads an own key of a string-keyed table, never one inherited from `Object.prototype`. */
function own<T>(
  table: Record<string, T> | undefined,
  key: string,
): T | undefined {
  return table !== undefined && Object.hasOwn(table, key)
    ? table[key]
    : undefined;
}

interface Run {
  id: number;
  repo: string;
  branch: string;
  version: string;
  views: number;
  name: string;
}

function compare(range: string): RunResult {
  const [, owner = "", repo = "", base = "", head = ""] =
    /^repos\/([^/]+)\/([^/]+)\/compare\/(\w+)\.\.\.(.+)$/.exec(range) ?? [];
  assert.equal(owner, "AntelopeJS");
  const known = (ref: string): boolean =>
    spawnSync("git", [
      "-C",
      join(root, repo),
      "rev-parse",
      "--verify",
      "--quiet",
      `${decodeURIComponent(ref)}^{commit}`,
    ]).status === 0;
  if (!known(base) || !known(head))
    return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  const ancestor = spawnSync("git", [
    "-C",
    join(root, repo),
    "merge-base",
    "--is-ancestor",
    base,
    decodeURIComponent(head),
  ]);
  return {
    status: 0,
    stdout: `${base === head ? "identical" : ancestor.status === 0 ? "ahead" : "diverged"}\n`,
    stderr: "",
  };
}

type View = "fail" | "running";

interface Fakes {
  down?: boolean;
  pullsDown?: boolean;
  compareDown?: boolean;
  views?: Record<string, View[]>;
  npm?: Record<string, string>;
  /** The dist-tags.latest npm serves for a name no run of the train released. */
  latest?: Record<string, string>;
  /** How many polls miss a name@version after its run succeeded: E404 for the version, the version before for dist-tags.latest. */
  lag?: Record<string, number>;
  dispatched?: (repo: string, fields: Record<string, string>) => void;
  /** `gh workflow run` prints the URL of the run it created, as gh 2.103 does outside a terminal. */
  prints?: boolean;
  /** `gh run list` never shows a run, as when the list lags behind the dispatch. */
  blind?: boolean;
}

interface FakeState {
  runs: Run[];
  released: Set<string>;
  latest: Map<string, string>;
  lags: Record<string, number>;
  conclusionOf: Map<string, string>;
}

const answer = (stdout: string, status = 0): RunResult => ({
  status,
  stdout,
  stderr: status === 0 ? "" : "failed",
});
const flag = (args: readonly string[], name: string): string =>
  args[args.indexOf(name) + 1] ?? "";

const distTag = (
  { latest, lags }: FakeState,
  gh: Fakes,
  name: string,
): RunResult => {
  const version = latest.get(name) ?? own(gh.latest, name);
  const spec = `${name}@${version}`;
  const lag = own(lags, spec) ?? 0;
  if (lag > 0) lags[spec] = lag - 1;
  if (version === undefined || lag > 0) return answer("previous\n");
  return answer(`${version}\n`);
};
const npmView = (
  { released, lags }: FakeState,
  gh: Fakes,
  spec: string,
): RunResult => {
  const version = spec.slice(spec.lastIndexOf("@") + 1);
  const lag = own(lags, spec) ?? 0;
  if (released.has(version) && lag > 0) lags[spec] = lag - 1;
  const held =
    own(gh.npm, spec) ??
    (released.has(version) && lag === 0 ? version : undefined);
  if (held === undefined)
    return { status: 1, stdout: "", stderr: "npm error code E404" };
  return held === "error" ? answer("", 1) : answer(`${held}\n`);
};

const viewRun = (
  { runs, released, latest, conclusionOf }: FakeState,
  gh: Fakes,
  repo: string,
  id: string | undefined,
): RunResult => {
  const run = runs.find((candidate) => String(candidate.id) === id);
  assert.ok(run, `no run ${id}`);
  const view =
    own(gh.views, repo)?.shift() ?? (run.views === 0 ? "running" : "done");
  run.views += 1;
  if (view === "fail") return answer("", 1);
  const status = view === "running" ? "in_progress" : "completed";
  const conclusion =
    status === "completed" ? (conclusionOf.get(repo) ?? "success") : "";
  if (conclusion === "success") {
    released.add(run.version);
    latest.set(run.name, run.version);
  }
  return answer(
    JSON.stringify({
      status,
      conclusion,
      url: `https://github.com/${repo}/actions/runs/${run.id}`,
    }),
  );
};

export function fakeSystem(
  conclusions: Record<string, string> = {},
  gh: Fakes = {},
) {
  const calls: string[][] = [];
  const sleeps: number[] = [];
  const runs: Run[] = [];
  const released = new Set<string>();
  const latest = new Map<string, string>();
  const lags = { ...gh.lag };
  const conclusionOf = new Map(Object.entries(conclusions));
  const state: FakeState = { runs, released, latest, lags, conclusionOf };
  let out = "";
  let err = "";
  const dispatch = (repo: string, args: readonly string[]): RunResult => {
    if (conclusionOf.get(repo) === "rejected") return answer("", 1);
    if (conclusionOf.get(repo) !== "lost")
      runs.push({
        id: 100 + runs.length,
        repo,
        branch: flag(args, "--ref"),
        version: flag(args, "-f").slice("release-version=".length),
        views: 0,
        name: "",
      });
    const fields = Object.fromEntries(
      args
        .filter((_, index) => args[index - 1] === "-f")
        .map((field) => [
          field.slice(0, field.indexOf("=")),
          field.slice(field.indexOf("=") + 1),
        ]),
    );
    const dispatched = runs.at(-1);
    if (dispatched !== undefined && conclusionOf.get(repo) !== "lost") {
      const shown = git(
        join(root, repo.slice(repo.indexOf("/") + 1)),
        "show",
        `${fields["release-commit"]}:${posix.join(fields["package-directory"] ?? ".", "package.json")}`,
      );
      const { name } = parseObject(shown);
      assert.ok(isString(name));
      dispatched.name = name;
    }
    gh.dispatched?.(repo, fields);
    return answer(
      gh.prints === true &&
        dispatched !== undefined &&
        conclusionOf.get(repo) !== "lost"
        ? `https://github.com/${repo}/actions/runs/${dispatched.id}\n`
        : "",
    );
  };
  const runGh = (args: readonly string[]): RunResult => {
    if (gh.down || (gh.pullsDown && args[0] === "pr")) return answer("", 1);
    if (args[0] === "pr")
      return answer(
        JSON.stringify(
          flag(args, "--base") === "main"
            ? (new Map(Object.entries(pulls)).get(flag(args, "--repo")) ?? [])
            : [],
        ),
      );
    if (args[0] === "api")
      return gh.compareDown
        ? { status: 1, stdout: "", stderr: "gh: Bad Gateway (HTTP 502)" }
        : compare(args[1] ?? "");
    const repo = flag(args, "--repo");
    if (args[0] === "workflow") return dispatch(repo, args);
    if (args[0] === "run" && args[1] === "list") {
      const listed = runs
        .filter((run) => gh.blind !== true && run.repo === repo)
        .map((run) => ({ databaseId: run.id, headBranch: run.branch }));
      return answer(JSON.stringify(listed));
    }
    return viewRun(state, gh, repo, args[2]);
  };
  const system: System = {
    run: (command, args) => {
      if (command === "git") {
        const result = spawnSync("git", args, { encoding: "utf8" });
        return {
          status: result.status ?? 1,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      }
      calls.push([...args]);
      if (command === "npm" && args[2] === "dist-tags.latest")
        return distTag(state, gh, args[1] ?? "");
      if (command === "npm") return npmView(state, gh, args[1] ?? "");
      return runGh(args);
    },
    sleep: (milliseconds) => {
      sleeps.push(milliseconds);
    },
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += `${text}\n`;
    },
    cacheDirectory: join(root, "cache"),
  };
  return { system, calls, sleeps, output: () => out, errors: () => err };
}

export function dispatches(calls: string[][]): string[][] {
  return calls
    .filter((args) => args[0] === "workflow")
    .map((args) => [
      args[4] ?? "",
      ...args.filter((_, index) => args[index - 1] === "-f"),
    ]);
}

export function tip(repository: string): string {
  return git(repository, "rev-parse", "main");
}

export function short(sha: string): string {
  return sha.slice(0, 7);
}

export const expectedPlan = (): string =>
  [
    "Release plan from main, 4 packages: 3 to release, 1 to repin",
    "",
    `1. @antelopejs/interface-database 0.4.2 -> 0.5.0 (minor)  AntelopeJS/interface-database@${short(tip(interfaceDatabase))}`,
    "     feat(query)!: drop the legacy cursor",
    `2. @antelopejs/mongodb 1.8.6 -> 1.8.7 (patch)  AntelopeJS/mongodb@${short(tip(mongodb))}`,
    "     fix(database): close the change feed",
    `     @antelopejs/interface-database 0.4.3-next.12.g${short(commits.cursor)} -> >=0.5.0 <0.6.0`,
    `3. @antelopejs/dms-database repins previews, publishes nothing  AntelopeJS/dms-database@${short(tip(dmsDatabase))}`,
    `     @antelopejs/mongodb 1.8.7-next.40.g${short(commits.feed)} -> >=1.8.7 <1.9.0`,
    `4. @antelopejs/dms-automation 0.11.1 -> 0.11.2 (patch)  AntelopeJS/dms:packages/automation@${short(tip(dms))}`,
    "     perf(automation): faster",
    "",
  ].join("\n");
