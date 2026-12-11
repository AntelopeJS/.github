import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readText } from "./read.ts";
import { hermeticGit, root, runStep } from "../workflows-helpers.ts";
import type { StepResult } from "../workflows-helpers.ts";
import { recordingNpm } from "../workflows-release-it.ts";

export const sleeper = join(root, "sleeper");
mkdirSync(sleeper);
writeFileSync(
  join(sleeper, "sleep"),
  `#!/bin/sh\necho "$@" >> "$FAKE_SLEEPS"\nif [ "$(wc -l < "$FAKE_SLEEPS")" -eq "\${FAKE_PUBLISHED_AFTER:-0}" ]; then printf '%s\\n' "$FAKE_PUBLISHED" >> "$FAKE_VIEWS"; fi\n`,
);
chmodSync(join(sleeper, "sleep"), 0o755);

export interface Publication {
  manifest: unknown;
  args: string[];
}

let previews = 0;
export function publishPreview(
  text: string,
  cwd: string,
  version: string,
  env: Record<string, string> = {},
): StepResult & { publication: Publication | null; sleeps: string } {
  previews += 1;
  const log = join(root, `npm-publish-${previews}.log`);
  const sleeps = join(root, `sleeps-${previews}.log`);
  writeFileSync(sleeps, "");
  assert.equal(runStep(text, "Write the publish script", cwd).status, 0);
  const { PATH = `${recordingNpm}:${process.env.PATH ?? ""}`, ...rest } = env;
  const ran = runStep(text, "Publish preview", cwd, {
    VERSION: version,
    TAG: "next",
    NPM_PUBLISH_LOG: log,
    ...hermeticGit,
    ...rest,
    PATH: `${sleeper}:${PATH}`,
    FAKE_SLEEPS: sleeps,
  });
  const result = { ...ran, sleeps: readText(sleeps) };
  if (!existsSync(log)) return { ...result, publication: null };
  const [directory = "", ...args] = readText(log).trimEnd().split("\n");
  const tarball = args.find((arg) => arg.endsWith(".tgz"));
  const manifest =
    tarball === undefined
      ? readText(join(directory, "package.json"))
      : spawnSync("tar", ["-xOzf", tarball, "package/package.json"], {
          encoding: "utf8",
        }).stdout;
  return {
    ...result,
    publication: {
      manifest: JSON.parse(manifest),
      args: args.filter((arg) => arg !== tarball),
    },
  };
}
