import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readText } from "../../release-train/helpers/read.ts";
import { root, stubs } from "./workflow.ts";

/** What the fake pnpm writes to a nested workspace's lockfile when it locks that workspace from its own folder. */
export const WORKSPACE_LOCK = "importers: [., ../interface]\n";

const workspaceStubs = join(root, "workspace-bin");
mkdirSync(workspaceStubs);
writeFileSync(
  join(workspaceStubs, "pnpm"),
  `#!/usr/bin/env bash
folder=.
if [ "$1" = --dir ]; then folder=$2; shift 2; fi
echo "$folder $*" >> "$PNPM_LOG"
case "$1 $2" in
  "install --lockfile-only") [ "$folder" = . ] || printf '${WORKSPACE_LOCK.replace("\n", "\\n")}' > "$folder/pnpm-lock.yaml" ;;
  "install --frozen-lockfile") [ ! -e "$folder/broken" ] ;;
  "update -r") [ ! -e "$folder/broken" ] ;;
  "run "*)
    script=$(jq -r --arg name "\${!#}" '.scripts[$name] // empty' package.json)
    [ -z "$script" ] || bash -c "$script" ;;
esac
`,
);
chmodSync(join(workspaceStubs, "pnpm"), 0o755);

let logs = 0;

/** The environment of a step run with the fake pnpm, and the pnpm calls it made, as `<folder> <arguments>`. */
export function workspacePnpm() {
  logs += 1;
  const log = join(root, `pnpm-${logs}.log`);
  return {
    env: {
      PATH: `${workspaceStubs}:${stubs}:${process.env.PATH}`,
      PNPM_LOG: log,
    },
    calls: () => (existsSync(log) ? readText(log).trimEnd().split("\n") : []),
  };
}

/** The files of a nested pnpm workspace in `folder`, with its own lockfile. */
export const nestedWorkspace = (folder: string, lock = "importers: [.]\n") => ({
  [`${folder}/package.json`]: '{"name":"nested"}\n',
  [`${folder}/pnpm-workspace.yaml`]: "packages:\n  - .\n",
  [`${folder}/pnpm-lock.yaml`]: lock,
});
