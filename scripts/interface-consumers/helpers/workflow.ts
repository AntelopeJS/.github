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

/** The lines of the workflow's `changed` job, which a caller's verdict sees through the call's result. */
export function changedJob(): string[] {
  const start = WORKFLOW.indexOf("  changed:");
  const end = WORKFLOW.findIndex(
    (line, index) => index > start && /^ {2}\S/.test(line),
  );
  return WORKFLOW.slice(start + 1, end);
}

/** The shell of the `changed` step, with the indentation of the workflow removed. */
function changedStep(): string {
  const step = changedJob().slice(changedJob().indexOf("        id: changed"));
  const body = step.slice(step.indexOf("        run: |") + 1);
  const end = body.findIndex(
    (line) => line.trim() !== "" && !line.startsWith("          "),
  );
  return body
    .slice(0, end === -1 ? undefined : end)
    .map((line) => line.slice(10))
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
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", changedStep()],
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

/** The shell of the `Name the tarball artifact` step of the job, with the indentation of the workflow removed. */
function artifactStep(job: string): string {
  const lines = workflowJob(job);
  const start = lines.indexOf("        id: artifact");
  const body = lines.slice(lines.indexOf("        run: |", start) + 1);
  const end = body.findIndex(
    (line) => line.trim() !== "" && !line.startsWith("          "),
  );
  return body
    .slice(0, end === -1 ? undefined : end)
    .map((line) => line.slice(10))
    .join("\n");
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
  const result = spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      `${artifactStep(job)}\ncat "$GITHUB_OUTPUT"`,
    ],
    {
      env: {
        ...process.env,
        DIRECTORY: directory,
        GITHUB_OUTPUT: path.join(
          fs.mkdtempSync(path.join(os.tmpdir(), "artifact-")),
          "out",
        ),
      },
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(
      `the artifact step failed on ${directory}: ${result.stderr}`,
    );
  return result.stdout.trim().replace(/^name=/, "");
}
