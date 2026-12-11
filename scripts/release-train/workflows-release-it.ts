import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fakeNpm, root } from "./workflows-helpers.ts";

/** The npm that the tests run; the stable run tests drive its `semver` through the README ranges script. */
export const realNpm = realpathSync(
  spawnSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).stdout.trim(),
);

/** A directory whose `npm` logs `npm publish` to `$NPM_PUBLISH_LOG` and runs every other command. */
export const recordingNpm = join(root, "recording-npm", "bin");
mkdirSync(recordingNpm, { recursive: true });
symlinkSync(
  join(dirname(realNpm), "..", "node_modules"),
  join(recordingNpm, "..", "node_modules"),
);
writeFileSync(
  join(recordingNpm, "npm"),
  `#!/bin/sh\nif [ "$1" = publish ]; then printf '%s\\n' "$PWD" "$@" > "$NPM_PUBLISH_LOG"; exit 0; fi\nexec '${realNpm}' "$@"\n`,
);
chmodSync(join(recordingNpm, "npm"), 0o755);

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
