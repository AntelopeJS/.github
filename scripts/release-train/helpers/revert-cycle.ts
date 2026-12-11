import { commit, git, manifest, pulls, repository } from "../fixtures.ts";

export type Stack =
  | "none"
  | "fix-on-removal"
  | "removal-on-fix"
  | "removal-on-grown-fix";
export const cycle = (
  name: string,
  reverts: (squash: string) => string,
  listed: boolean,
  stack: Stack,
) =>
  repository(name, (path) => {
    commit(path, "feat: first", {
      "package.json": manifest(name, "0.5.2"),
      "src/rows.ts": "export const rows = 1;\n",
    });
    git(path, "tag", "v0.5.2");
    const task = (
      branch: string,
      base: string | null,
      subject: string,
      files: Record<string, string>,
    ): string => {
      git(
        path,
        "checkout",
        "--quiet",
        ...(base === null ? [branch] : ["-b", branch, base]),
      );
      return commit(path, subject, files);
    };
    const squash = (branch: string, title: string): string => {
      git(path, "checkout", "--quiet", "main");
      git(path, "merge", "--quiet", "--squash", branch);
      return commit(path, title, {});
    };
    const removalTask = (base: string) =>
      task("remove", base, "refactor(builder)!: remove the sample rows", {
        "src/rows.ts": "export {};\n",
      });
    const fixTask = (base: string | null) =>
      task("fix", base, "fix(builder): close the cursor", {
        "src/cursor.ts": "export {};\n",
      });
    const squashRemoval = () =>
      squash("remove", "refactor(builder)!: remove the sample rows (#1093)");
    const squashFix = () =>
      squash("fix", "fix(builder): close the cursor (#1094)");
    const { removal, fix } = {
      none: () => {
        const removal = {
          head: removalTask("main"),
          squash: squashRemoval(),
        };
        return {
          removal,
          fix: { head: fixTask("main"), squash: squashFix() },
        };
      },
      "fix-on-removal": () => {
        const removal = {
          head: removalTask("main"),
          squash: squashRemoval(),
        };
        return {
          removal,
          fix: { head: fixTask("remove"), squash: squashFix() },
        };
      },
      "removal-on-fix": () => {
        const fix = { head: fixTask("main"), squash: squashFix() };
        return {
          fix,
          removal: { head: removalTask("fix"), squash: squashRemoval() },
        };
      },
      "removal-on-grown-fix": () => {
        task("fix", "main", "feat(builder): add paging", {
          "src/paging.ts": "export {};\n",
        });
        const head = removalTask("fix");
        const fix = { head: fixTask(null), squash: squashFix() };
        return { fix, removal: { head, squash: squashRemoval() } };
      },
    }[stack]();
    const restore = {
      head: task(
        "restore",
        "main",
        `revert: remove the sample rows (#1093)\n\nThis reverts commit ${removal.squash.slice(0, 9)}.`,
        { "src/rows.ts": "export const rows = 1;\n" },
      ),
      squash: squash(
        "restore",
        `refactor(builder): restore the sample rows (#1098)\n\nPuts it back.\n\n${reverts(removal.squash)}`,
      ),
    };
    const merged = [removal, fix, restore].map(({ head, squash }, index) => ({
      number: [1093, 1094, 1098][index],
      mergeCommit: { oid: squash },
      headRefOid: head,
    }));
    pulls[`AntelopeJS/${name}`] = listed ? merged : [];
  });
