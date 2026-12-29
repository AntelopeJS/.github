import { join } from "node:path";
import { stubs } from "../workflows-helpers.ts";

export const pickStep =
  "Pick the Windows legs and Stress from the event, the day and the repository visibility";
export const fakes = (weekday: number) => {
  const bin = stubs(`eligibility-bin-${weekday}`, {
    gh: '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$GH_LOG"\n[ -n "$FAKE_VISIBILITY" ] || exit 1\necho "$FAKE_VISIBILITY"\n',
    date: `#!/usr/bin/env bash\n[ "$*" = "-u +%u" ] || exit 1\necho ${weekday}\n`,
  });
  const log = join(bin, "gh.log");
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
