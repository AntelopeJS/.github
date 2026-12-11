import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../workflows-helpers.ts";

export const pickStep =
  "Pick the Windows legs and Stress from the event, the day and the repository visibility";
export const fakes = (weekday: number) => {
  const bin = join(root, `eligibility-bin-${weekday}`);
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "gh.log");
  writeFileSync(
    join(bin, "gh"),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$GH_LOG"\n[ -n "$FAKE_VISIBILITY" ] || exit 1\necho "$FAKE_VISIBILITY"\n',
  );
  writeFileSync(
    join(bin, "date"),
    `#!/usr/bin/env bash\n[ "$*" = "-u +%u" ] || exit 1\necho ${weekday}\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "date"), 0o755);
  return {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GH_LOG: log,
      GITHUB_REPOSITORY: "AntelopeJS/x",
    },
    log,
  };
};
export const monday = 1;
export const sunday = 7;
