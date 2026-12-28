import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WORKFLOW = fs
  .readFileSync(
    path.join(
      import.meta.dirname,
      "../../../.github/workflows/interface-consumers.yml",
    ),
    "utf8",
  )
  .split("\n");

/** The shell of the step of the job that `line` names, with the indentation of the workflow removed. */
function stepShell(job: string, line: string): string {
  const lines = workflowJob(job);
  const start = lines.indexOf(line);
  const body = lines.slice(lines.indexOf("        run: |", start) + 1);
  const end = body.findIndex(
    (text) => text.trim() !== "" && !text.startsWith("          "),
  );
  return body
    .slice(0, end === -1 ? undefined : end)
    .map((text) => text.slice(10))
    .join("\n");
}

/** Runs the `changed` step for the event in the checkout, as a runner does, and returns what it writes to `GITHUB_OUTPUT`. */
export function changedOutput(
  event: string,
  checkout: string,
  env: NodeJS.ProcessEnv,
): string {
  const output = path.join(checkout, "github-output");
  fs.writeFileSync(output, "");
  const result = spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      stepShell("discover", "        id: changed"),
    ],
    {
      cwd: checkout,
      env: {
        ...env,
        EVENT: event,
        DIRECTORY: ".",
        PATHS: "",
        GITHUB_OUTPUT: output,
      },
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(`the changed step failed on ${event}: ${result.stderr}`);
  return fs.readFileSync(output, "utf8");
}

/** Packs the interface at the root of the checkout and compares it with its parent's, as the `discover` job does, and returns what the comparison writes to `GITHUB_OUTPUT`. */
export function packageOutput(
  checkout: string,
  env: NodeJS.ProcessEnv,
): string {
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "package-"));
  const output = path.join(runnerTemp, "github-output");
  for (const line of [
    "      - name: Pack the interface",
    "        id: package",
  ]) {
    const result = spawnSync(
      "bash",
      [
        "--noprofile",
        "--norc",
        "-eo",
        "pipefail",
        "-c",
        stepShell("discover", line),
      ],
      {
        cwd: checkout,
        env: {
          ...env,
          DIRECTORY: ".",
          RUNNER_TEMP: runnerTemp,
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: path.join(runnerTemp, "summary"),
          SCRIPT: path.join(import.meta.dirname, "../interface-consumers.ts"),
        },
        encoding: "utf8",
      },
    );
    if (result.status !== 0)
      throw new Error(
        `${line.trim()} failed: ${result.stdout}${result.stderr}`,
      );
  }
  const written = fs.readFileSync(output, "utf8");
  fs.rmSync(runnerTemp, { recursive: true, force: true });
  return written;
}

/** The lines of a job of the workflow. */
export function workflowJob(job: string): string[] {
  const start = WORKFLOW.indexOf(`  ${job}:`);
  const end = WORKFLOW.findIndex(
    (line, index) => index > start && /^ {2}\S/.test(line),
  );
  return WORKFLOW.slice(start + 1, end === -1 ? undefined : end);
}

/** Runs the artifact naming step of the job for a caller's interface directory and returns the artifact name. */
export function artifactName(job: string, directory: string): string {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-"));
  const result = spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      `${stepShell(job, "        id: artifact")}\ncat "$GITHUB_OUTPUT"`,
    ],
    {
      env: {
        ...process.env,
        DIRECTORY: directory,
        GITHUB_OUTPUT: path.join(temp, "out"),
      },
      encoding: "utf8",
    },
  );
  fs.rmSync(temp, { recursive: true, force: true });
  if (result.status !== 0)
    throw new Error(
      `the artifact step failed on ${directory}: ${result.stderr}`,
    );
  return result.stdout.trim().replace(/^name=/, "");
}
