import type { ModeInputs } from "./release-npm.ts";
import { head, root, runStep, text } from "../workflows-helpers.ts";

export const mode = (
  event: string,
  ref: string,
  inputs: Partial<ModeInputs> = {},
) => {
  const {
    version = "",
    commit = head,
    pullRequest = "",
    preview = "false",
    rehearsal = "false",
  } = inputs;
  return runStep(text, "Resolve release mode", root, {
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: ref,
    DEFAULT_BRANCH: "main",
    RELEASE_VERSION: version,
    RELEASE_COMMIT: commit,
    PULL_REQUEST: pullRequest,
    PREVIEW: preview,
    REHEARSAL: rehearsal,
  });
};
