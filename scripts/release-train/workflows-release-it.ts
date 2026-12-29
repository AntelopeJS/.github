import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  fakeNpm,
  hermeticGit,
  root,
  runStep,
  stubs,
  text,
} from "./workflows-helpers.ts";
import type { StepResult } from "./workflows-helpers.ts";

/** The npm that the tests run; the stable run tests drive its `semver` through the README ranges script. */
export const realNpm = realpathSync(
  spawnSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).stdout.trim(),
);

/** A directory whose `npm` logs `npm publish` to `$NPM_PUBLISH_LOG` and runs every other command. */
export const recordingNpm = stubs("recording-npm/bin", {
  npm: `#!/bin/sh\nif [ "$1" = publish ]; then printf '%s\\n' "$PWD" "$@" > "$NPM_PUBLISH_LOG"; exit 0; fi\nexec '${realNpm}' "$@"\n`,
});
symlinkSync(
  join(dirname(realNpm), "..", "node_modules"),
  join(recordingNpm, "..", "node_modules"),
);

/** A directory that holds the fake `gh` alone. */
export const ghOnly = join(root, "gh-only");
mkdirSync(ghOnly);
symlinkSync(join(fakeNpm, "gh"), join(ghOnly, "gh"));

/** The `bin/release-it.js` of release-it 19. */
export const releaseIt = process.env.RELEASE_IT ?? "";
assert.ok(
  existsSync(releaseIt),
  "RELEASE_IT names the bin/release-it.js of release-it 19, which the stable run tests drive",
);

/** Options for running the stable release steps on a runner checkout. */
export interface StableReleaseOptions {
  runner: string;
  directory?: string;
  version: string;
  repository?: string;
  npmBin?: string;
  env?: Record<string, string>;
  expectSuccess?: boolean;
}

export function releaseStable({
  runner,
  directory = ".",
  version,
  repository = "AntelopeJS/x",
  npmBin = recordingNpm,
  env: extraEnv = {},
  expectSuccess = true,
}: StableReleaseOptions): StepResult {
  const pkg = join(runner, directory);
  mkdirSync(join(pkg, "node_modules", ".bin"), { recursive: true });
  symlinkSync(releaseIt, join(pkg, "node_modules", ".bin", "release-it"));
  const env = {
    ...hermeticGit,
    PATH: `${npmBin}:${ghOnly}:${process.env.PATH ?? ""}`,
    RELEASE_VERSION: version,
    FAKE_PULLS: "[]",
    GITHUB_REPOSITORY: repository,
    DEFAULT_BRANCH: "main",
    GITHUB_TOKEN: "token",
    GITHUB_REF_NAME: "main",
    ...extraEnv,
  };
  for (const [step, cwd] of [
    ["Configure release identity", runner],
    ["Apply dependency ranges", pkg],
    ["Write the publish script", pkg],
    ["Write the README ranges script", pkg],
    ["Write release notes", pkg],
  ] as const) {
    const result = runStep(text, step, cwd, env);
    assert.equal(result.status, 0, `${step}\n${result.stdout}${result.stderr}`);
  }
  const published = runStep(text, "Publish stable release", pkg, env);
  if (expectSuccess)
    assert.equal(
      published.status,
      0,
      `Publish stable release\n${published.stdout}${published.stderr}`,
    );
  return published;
}
