import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isObject, parseJson } from "../ci-metrics/json.ts";

/** The manifest fields nothing reads from an installed package: only the interface's own checkout uses them. */
const OWN_FIELDS = new Set(["devDependencies", "packageManager", "scripts"]);
/** The scripts a package manager runs in an installed package. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];
const MANIFEST = path.join("package", "package.json");

/** What a consumer reads of the packed manifest, in its order: the order of the conditions of `exports` decides which one wins. */
function consumedManifest(text: string): string {
  const manifest = parseJson(text);
  if (!isObject(manifest)) throw new Error(`${MANIFEST} is not an object.`);
  const { scripts } = manifest;
  return JSON.stringify([
    Object.entries(manifest).filter(([field]) => !OWN_FIELDS.has(field)),
    INSTALL_SCRIPTS.map((name) => (isObject(scripts) ? scripts[name] : null)),
  ]);
}

/** The files a consumer builds against, by path. Markdown is left out: no build or typecheck reads it. */
function packedFiles(tarball: string, directory: string): Map<string, string> {
  fs.mkdirSync(directory, { recursive: true });
  execFileSync("tar", ["-xzf", path.resolve(tarball), "-C", directory]);
  const files = new Map<string, string>();
  for (const entry of fs.readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory() || entry.name.endsWith(".md")) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set(
      path.relative(directory, file),
      fs.readFileSync(file).toString("base64"),
    );
  }
  files.set(
    MANIFEST,
    consumedManifest(fs.readFileSync(path.join(directory, MANIFEST), "utf8")),
  );
  return files;
}

const [base, head, workdir] = process.argv.slice(2);
if (workdir === undefined)
  throw new Error(
    "Usage: same-package.ts <base-tarball> <head-tarball> <workdir>\n  prints true when a consumer builds against the same files with both tarballs, else false and, on stderr, the files that differ",
  );
const before = packedFiles(base, path.join(workdir, "base"));
const after = packedFiles(head, path.join(workdir, "head"));
const differing = [...new Set([...before.keys(), ...after.keys()])].filter(
  (file) => before.get(file) !== after.get(file),
);
for (const file of differing) process.stderr.write(`differs: ${file}\n`);
process.stdout.write(`${differing.length === 0}\n`);
