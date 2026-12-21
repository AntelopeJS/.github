import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitFiles, git, root } from "../workflows-helpers.ts";

/** A repository with two squashed promotions of `next` and the tasks of the second, with the pull requests GitHub lists for them. */
export function cycleRepository() {
  const repo = join(root, `release-cycle`);
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--initial-branch=main");
  const by = (author: string, subject: string, body = ""): string => {
    writeFileSync(join(repo, "log.txt"), `${subject}\n`, { flag: "a" });
    git(repo, "add", "--all");
    git(
      repo,
      "commit",
      "--quiet",
      `--author=${author} <a@example.com>`,
      "-m",
      subject,
      ...(body === "" ? [] : ["-m", body]),
    );
    return git(repo, "rev-parse", "HEAD");
  };
  const antony = "Antony Rizzitelli";
  commitFiles(repo, "feat: first", { "package.json": "{}\n" });
  git(repo, "checkout", "--quiet", "-b", "next");
  const oldHead = by(antony, "fix: an old task (#88)");
  git(repo, "checkout", "--quiet", "main");
  git(repo, "merge", "--quiet", "--squash", "next");
  git(repo, "commit", "--quiet", "-m", "fix: promote next (#90)");
  const oldSquash = git(repo, "rev-parse", "HEAD");
  commitFiles(repo, "chore(release): v0.4.1", {
    "CHANGELOG.md": "## v0.4.1\n",
  });
  git(repo, "tag", "v0.4.1");
  git(repo, "checkout", "--quiet", "next");
  git(repo, "merge", "--quiet", "--no-ff", "--no-edit", "main");
  by(antony, "feat(query): ReadCursor hands over rows in batches (#97)");
  const guard = by("Carol", "fix: guard the empty batch");
  const close = by(
    "Carol",
    "fix(cursor): close on error",
    "BREAKING CHANGE: the cursor throws\non a failed read.\n\nCo-authored-by: Bob <b@example.com>",
  );
  by("renovate[bot]", "ci: run the checks on Windows (#94)");
  by("Bob", "Update the README");
  by(antony, "wip: half done");
  by(antony, "fix(deps): depend on the stable @antelopejs/core");
  const head = by(
    antony,
    "feat(query)!: rename ReadCursor.next to ReadCursor.read (#101)",
    [
      "## Summary",
      "",
      "Rename the read.",
      "",
      "### Breaking change",
      "",
      "`ReadCursor.next` no longer exists. Migration: call `ReadCursor.read`.",
      "",
      "```sh",
      "# find the callers",
      "rg ReadCursor.next",
      "```",
      "",
      "## Related issue",
      "",
      "Closes #99 and fixes AntelopeJS/core#12",
    ].join("\n"),
  );
  git(repo, "checkout", "--quiet", "main");
  git(repo, "merge", "--quiet", "--squash", "next");
  git(
    repo,
    "commit",
    "--quiet",
    "-m",
    "feat(query): batch reads and cursor fixes (#122)",
  );
  const squash = git(repo, "rev-parse", "HEAD");
  const pulls = [
    { number: 122, mergeCommit: { oid: squash }, headRefOid: head },
    { number: 90, mergeCommit: { oid: oldSquash }, headRefOid: oldHead },
    {
      number: 89,
      mergeCommit: { oid: oldSquash },
      headRefOid: "d".repeat(40),
    },
    {
      number: 7,
      mergeCommit: { oid: "e".repeat(40) },
      headRefOid: "f".repeat(40),
    },
  ];
  return { repo, guard, close, pulls };
}
