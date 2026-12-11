import { antelopeKnipConfig } from "@antelopejs/tooling-configs/knip";

export default {
  ...antelopeKnipConfig({
    ignoreBinaries: ["build", "playwright", "release-it"],
    ignoreDependencies: ["lefthook"],
  }),
  ignoreWorkspaces: ["scripts/test-tools"],
};
