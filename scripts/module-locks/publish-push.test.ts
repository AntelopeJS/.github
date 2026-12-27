import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { refresh } from "./helpers/module-locks.ts";
import {
  git,
  nextRun,
  repoFile,
  repository,
  root,
  runStep,
  write,
} from "./helpers/workflow.ts";

const BOT = "41898282+github-actions[bot]@users.noreply.github.com";
const BRANCH = "antelopejs/published";
const TITLE = "build(deps): refresh";

interface Publisher {
  name: string;
  text: string;
  step: string;
  patch: string;
}

const publishers: Publisher[] = [
  {
    name: "module-locks-refresh.yml",
    text: refresh,
    step: "Push the refreshed locks",
    patch: "module-locks/refresh.patch",
  },
  {
    name: "template-demo-sync.yml",
    text: repoFile(".github/workflows/template-demo-sync.yml"),
    step: "Push the synced demo",
    patch: "demo-sync/sync.patch",
  },
];

/** Publishes a change, lets `between` act on the checkout that holds its commit, then publishes another one. */
function publishTwice(
  { text, step, patch }: Publisher,
  between: (dir: string) => void,
) {
  const dir = repository({ "a.txt": "old\n" });
  const origin = git(dir, "remote", "get-url", "origin");
  const publish = (content: string) => {
    git(dir, "reset", "-q", "--hard", "origin/main");
    write(dir, { "a.txt": `${content}\n` });
    const temp = join(root, `publish-push-${nextRun()}`);
    write(temp, { [patch]: `${git(dir, "diff")}\n` });
    git(dir, "reset", "-q", "--hard");
    const result = runStep(text, step, dir, {
      RUNNER_TEMP: temp,
      GH_TOKEN: "t",
      GITHUB_REPOSITORY: "AntelopeJS/x",
      TARGET: "AntelopeJS/x",
      SOURCE_SHA: "26f16f3",
      BRANCH,
      TITLE,
      GIT_AUTHOR_EMAIL: BOT,
      GIT_COMMITTER_EMAIL: BOT,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${origin}.insteadOf`,
      GIT_CONFIG_VALUE_0:
        "https://x-access-token:t@github.com/AntelopeJS/x.git",
    });
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  publish("first");
  between(dir);
  const { outputs, stdout } = publish("second");
  return {
    kept: outputs.kept,
    stdout,
    commits: git(origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"),
    content: git(origin, "show", `${BRANCH}:a.txt`),
  };
}

for (const publisher of publishers)
  describe(`the push of ${publisher.name}`, () => {
    test("replaces the commit of its last run", () => {
      const run = publishTwice(publisher, () => {});
      assert.equal(run.kept, undefined);
      assert.deepEqual(run.commits, [TITLE]);
      assert.equal(run.content, "second");
    });

    test("keeps a commit someone added to its branch, and says so", () => {
      const run = publishTwice(publisher, (dir) => {
        git(dir, "commit", "-q", "--allow-empty", "-m", "fix: by hand");
        git(dir, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
      });
      assert.deepEqual(run.commits, ["fix: by hand", TITLE]);
      assert.equal(run.kept, "true");
      assert.match(run.stdout, /::notice::/);
    });

    test("keeps its own commit once someone amended it", () => {
      const run = publishTwice(publisher, (dir) => {
        git(dir, "commit", "-q", "--amend", "-m", "fix: amended");
        git(dir, "push", "-qf", "origin", `HEAD:refs/heads/${BRANCH}`);
      });
      assert.deepEqual(run.commits, ["fix: amended"]);
      assert.equal(run.kept, "true");
    });
  });
