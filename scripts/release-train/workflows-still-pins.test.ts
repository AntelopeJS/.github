import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { repository, runStep, text } from "./workflows-helpers.ts";

describe("release-npm.yml leftover preview pins", () => {
  test("Apply dependency ranges fails on each tracked file or lock folder that still names a preview it moved, and on nothing else", () => {
    const database = "0.4.3-next.117.g3645dff";
    const mongodb = "1.8.16-next.266.gc88c5e7";
    const frontend = "1.2.0-next.4.gabc1234";
    const config = `export default {\n  modules: {\n    mongodb: { source: { type: "package", package: "@antelopejs/mongodb", version: "${mongodb}" } },\n  },\n};\n`;
    const { directory } = repository("release-still-pins", {
      "package.json": `${JSON.stringify(
        {
          name: "@antelopejs/dms-lang",
          version: "0.4.0",
          dependencies: { "@antelopejs/interface-database": database },
          devDependencies: { "@antelopejs/dms-frontend": frontend },
        },
        null,
        2,
      )}\n`,
      "packages/sub/package.json": `${JSON.stringify({ name: "sub", dependencies: { "@antelopejs/mongodb": `^${mongodb}` } }, null, 2)}\n`,
      "packages/sub/package-lock.json": `{"version": "${mongodb}"}\n`,
      "playground/antelope.config.ts": config,
      [`playground/antelope-lock/@antelopejs/mongodb@${mongodb}/pnpm-lock.yaml`]: `version: ${mongodb}\n`,
      [`e2e/antelope-lock/@antelopejs/mongodb@${mongodb}/pnpm-lock.yaml`]: `version: ${mongodb}\n`,
      [`e2e/antelope-lock/@antelopejs/mongodb@${mongodb}/package.json`]: `{"version": "${mongodb}"}\n`,
      "README.md": `# dms-lang\n\n| interface-database | ${database} |\n| dms-frontend | ${frontend} |\n`,
      "docs/notes.md": `Not this one: ${database}7, nor ${mongodb.replace("266", "2660")}.\n`,
      "src/test/harness.ts": `export const harness = {\n  package: "@antelopejs/mongodb",\n  version: "^${mongodb}",\n};\n`,
      "CHANGELOG.md": `- depend on ${database}\n`,
      "pnpm-lock.yaml": `version: ${database}\n`,
    });
    const applied = runStep(text, "Apply dependency ranges", directory, {
      MODE: "stable",
      DEPENDENCY_RANGES: JSON.stringify({
        "@antelopejs/interface-database": ">=0.5.0 <0.6.0",
        "@antelopejs/mongodb": ">=1.9.0 <1.10.0",
      }),
    });
    assert.equal(applied.status, 1, applied.stderr);
    const lock = `e2e/antelope-lock/@antelopejs/mongodb@${mongodb}`;
    assert.deepEqual(
      applied.stdout.split("\n").filter((line) => line.startsWith("::error")),
      [
        `::error file=README.md,line=3::README.md still pins @antelopejs/interface-database ${database}, which this release moves to >=0.5.0 <0.6.0. Move it to the range or drop it, then rerun.`,
        `::error file=${lock}::${lock} still pins @antelopejs/mongodb ${mongodb}, which this release moves to >=1.9.0 <1.10.0. Move it to the range or drop it, then rerun.`,
        `::error file=src/test/harness.ts,line=3::src/test/harness.ts still pins @antelopejs/mongodb ${mongodb}, which this release moves to >=1.9.0 <1.10.0. Move it to the range or drop it, then rerun.`,
      ],
    );
    assert.equal(applied.outputs, "");
  });
});
