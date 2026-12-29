import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, test } from "node:test";
import { publishPreview } from "./helpers/publish-preview.ts";
import {
  packingNpm,
  siblingPins,
  siblingsRepository,
} from "./helpers/publish-siblings.ts";
import type { JsonObject } from "../ci-metrics/json.ts";
import { git, hermeticGit, runStep, text } from "./workflows-helpers.ts";
import { recordingNpm } from "./workflows-release-it.ts";

describe("release-npm.yml sibling previews", () => {
  test("a preview pins the preview of a workspace sibling whose packed declarations changed since its latest release, from its commit or its unreleased next, waiting up to 5 minutes for npm to show that preview, and gives every other sibling its stable range", () => {
    const { directory, sha, views, registry, suffix } = siblingsRepository();
    const resolve = (env: Record<string, string> = {}) =>
      runStep(
        text,
        "Resolve release version",
        join(directory, "packages", "x"),
        {
          PATH: `${registry}:${process.env.PATH ?? ""}`,
          MODE: "preview",
          GITHUB_SHA: sha,
          FAKE_VIEWS: views,
          ...hermeticGit,
          ...env,
        },
      );
    const down = resolve({ FAKE_DOWN: "@antelopejs/interface-x version" });
    assert.deepEqual([down.status, down.outputs], [1, ""]);
    const resolved = resolve();
    assert.equal(resolved.status, 0, resolved.stderr);
    const pins = siblingPins(suffix);
    assert.equal(
      resolved.outputs,
      `pins=${JSON.stringify(pins)}\nversion=0.12.2-${suffix}\n`,
    );
    const installed = spawnSync(
      "pnpm",
      ["install", "--offline", "--no-frozen-lockfile", "--silent"],
      { cwd: directory, encoding: "utf8" },
    );
    assert.equal(installed.status, 0, installed.stderr);
    const packing = packingNpm(registry);
    const publish = (pinned: JsonObject, env: Record<string, string> = {}) =>
      publishPreview(
        text,
        join(directory, "packages", "x"),
        `0.12.2-${suffix}`,
        {
          PATH: `${packing}:${recordingNpm}:${process.env.PATH ?? ""}`,
          PINS: JSON.stringify(pinned),
          FAKE_VIEWS: views,
          ...env,
        },
      );
    const missing = publish(pins);
    assert.deepEqual(
      [missing.status, missing.publication, missing.sleeps],
      [1, null, "10\n".repeat(30)],
    );
    assert.match(
      missing.stderr,
      new RegExp(
        `@antelopejs/interface-x@0\\.10\\.1-${suffix} is not on the registry\\. Dispatch the preview of packages/interface-x first`,
      ),
    );
    const unreachable = publish(pins, {
      FAKE_DOWN: `@antelopejs/interface-x@0.10.1-${suffix} version`,
    });
    assert.deepEqual(
      [
        unreachable.status,
        unreachable.publication,
        /Dispatch/.test(unreachable.stderr),
        unreachable.sleeps,
      ],
      [1, null, false, ""],
    );
    assert.match(
      unreachable.stderr,
      new RegExp(
        `^npm view @antelopejs/interface-x@0\\.10\\.1-${suffix} version failed: npm error code E500$`,
        "m",
      ),
    );
    const preview = publish(pins, {
      FAKE_PUBLISHED_AFTER: "3",
      FAKE_PUBLISHED: `@antelopejs/interface-x@0.10.1-${suffix} version\t0.10.1-${suffix}`,
    });
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(preview.sleeps, "10\n".repeat(3));
    assert.deepEqual(preview.publication?.manifest, {
      name: "@antelopejs/x",
      version: `0.12.2-${suffix}`,
      dependencies: {
        "@antelopejs/interface-x": `0.10.1-${suffix}`,
        "@antelopejs/interface-y": "^0.4.0",
        "@antelopejs/interface-z": "^0.2.0",
      },
      gitHead: sha,
    });
    assert.deepEqual(preview.publication?.args, ["publish", "--tag", "next"]);
    git(directory, "checkout", "--", "packages/x/package.json");
    const unreleased = publish({
      "@antelopejs/interface-z": {
        ...pins["@antelopejs/interface-z"],
        latest: "",
      },
    });
    assert.equal(unreleased.status, 0, unreleased.stderr);
    assert.deepEqual(unreleased.publication?.manifest, {
      name: "@antelopejs/x",
      version: `0.12.2-${suffix}`,
      dependencies: {
        "@antelopejs/interface-x": "^0.10.0",
        "@antelopejs/interface-y": "^0.4.0",
        "@antelopejs/interface-z": "0.2.1-next.2.g1111111",
      },
      gitHead: sha,
    });
  });
});
