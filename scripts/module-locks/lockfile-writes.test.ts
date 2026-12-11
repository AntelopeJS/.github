import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { listDirectory } from "../release-train/helpers/read.ts";
import {
  isReusable,
  lockfileWrites,
  writesRootOnly,
} from "./helpers/lockfile-writes.ts";
import type { LockfileScope } from "./helpers/lockfile-writes.ts";
import { repoFile } from "./helpers/workflow.ts";

const workflows = listDirectory(
  new URL("../../.github/workflows/", import.meta.url),
)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({ file, text: repoFile(`.github/workflows/${file}`) }));

/** A one-step workflow that runs `script`. */
const workflow = (script: string, reusable = true): string =>
  `name: fixture\non:\n  ${reusable ? "workflow_call" : "push"}:\njobs:\n  job:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Lock\n        run: |\n${script
    .split("\n")
    .map((line) => `          ${line}`)
    .join("\n")}\n`;

const ENUMERATE =
  "git ls-files -z -- ':(glob)**/pnpm-workspace.yaml' | while IFS= read -r -d '' workspace; do";

describe("a reusable workflow that writes a pnpm lockfile also writes it in each nested workspace", () => {
  for (const { file, text } of workflows.filter(({ text: body }) =>
    isReusable(body),
  )) {
    test(file, () => {
      assert.equal(
        writesRootOnly(text),
        false,
        `${file} writes a lockfile at the root only: ${lockfileWrites(text)
          .map(({ command }) => command)
          .join("; ")}`,
      );
    });
  }

  test("the detector still sees the root and nested writes of the three workflows whose nested writes were missing", () => {
    for (const file of [
      "ci-renovate-sync.yml",
      "release-npm.yml",
      "module-locks-refresh.yml",
    ]) {
      const scopes = new Set(
        lockfileWrites(
          workflows.find((candidate) => candidate.file === file)?.text ?? "",
        ).map(({ scope }) => scope),
      );
      assert.deepEqual([...scopes].sort(), ["nested", "root"], file);
    }
  });
});

describe("the detector", () => {
  const table: [string, LockfileScope | undefined][] = [
    ["pnpm install --lockfile-only", "root"],
    ["pnpm install --lockfile-only --reporter=silent", "root"],
    ["pnpm i --lockfile-only", "root"],
    ["pnpm install --no-frozen-lockfile", "root"],
    ["pnpm update -r '@antelopejs/*' --no-save", "root"],
    ["pnpm up vue", "root"],
    ["pnpm dedupe", "root"],
    ["pnpm --dir . dedupe --lockfile-only", "root"],
    ['pnpm --dir "$folder" install --lockfile-only', "nested"],
    [
      'pnpm --dir "$root/$folder" install --lockfile-only --reporter append-only',
      "nested",
    ],
    ["pnpm --dir=playground update -r", "nested"],
    ["pnpm -C playground install --no-frozen-lockfile", "nested"],
    ["pnpm install --frozen-lockfile", undefined],
    ["pnpm install --frozen-lockfile --lockfile-only", undefined],
    ["pnpm install", undefined],
    ["pnpm dedupe --check", undefined],
    ["pnpm run --silent --if-present sync", undefined],
    ["pnpm --filter app run install --lockfile-only", undefined],
  ];
  for (const [command, scope] of table) {
    test(`${command} ${scope === undefined ? "writes no lockfile" : `writes the ${scope} lockfile`}`, () => {
      assert.deepEqual(
        lockfileWrites(workflow(command)).map((write) => write.scope),
        scope === undefined ? [] : [scope],
      );
    });
  }

  test("an echoed command is no write", () => {
    assert.deepEqual(
      lockfileWrites(workflow('echo "run pnpm install --lockfile-only"')),
      [],
    );
  });

  test("finds a command after a condition or inside a subshell", () => {
    const writes = lockfileWrites(
      workflow(
        'if ! git diff --quiet -- package.json; then\n  pnpm install --lockfile-only >&2\nfi\n[ -z "$moved" ] || pnpm --dir "$folder" install --lockfile-only',
      ),
    );
    assert.deepEqual(
      writes.map((write) => write.scope),
      ["root", "nested"],
    );
  });

  test("flags a reusable workflow that locks the root alone, however it writes the lockfile", () => {
    for (const script of [
      "pnpm install --lockfile-only",
      "pnpm install --no-frozen-lockfile",
      "pnpm update -r",
      "pnpm dedupe",
    ]) {
      assert.equal(writesRootOnly(workflow(script)), true, script);
    }
  });

  test("flags a workflow whose nested write names one literal folder, not the workspaces of the repository", () => {
    assert.equal(
      writesRootOnly(
        workflow(
          "pnpm install --lockfile-only\npnpm --dir playground install --lockfile-only",
        ),
      ),
      true,
    );
  });

  test("passes a workflow that locks the root and each workspace it finds", () => {
    const script = `pnpm install --lockfile-only\n${ENUMERATE}\n  folder=$(dirname "$workspace")\n  pnpm --dir "$folder" install --lockfile-only\ndone`;
    assert.equal(writesRootOnly(workflow(script)), false);
  });

  test("passes a workflow that writes no lockfile", () => {
    assert.equal(
      writesRootOnly(workflow("pnpm install --frozen-lockfile")),
      false,
    );
  });

  test("tells a reusable workflow from one that is not", () => {
    assert.equal(isReusable(workflow("pnpm install")), true);
    assert.equal(isReusable(workflow("pnpm install", false)), false);
  });
});
