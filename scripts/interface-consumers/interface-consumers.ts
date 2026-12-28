import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isObject, isText, parseJson, type Json } from "../ci-metrics/json.ts";

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** How many repositories `discover` reads at once: each one waits on the network, not on a CPU. */
const DISCOVER_CONCURRENCY = 16;

interface InterfacePackage {
  name: string;
  owner: string;
  repository: string;
}

/** Runs a command and returns its standard output. A failure prints the command's whole output and rejects. */
function run(
  command: string,
  args: readonly string[],
  cwd?: string,
): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const child = execFile(
    command,
    args,
    { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error === null) {
        resolve(stdout);
        return;
      }
      process.stderr.write(`${stdout}${stderr}`);
      reject(
        new Error(
          `${command} ${args.join(" ")} failed in ${cwd ?? process.cwd()} (exit ${error.code ?? error.signal})`,
        ),
      );
    },
  );
  child.stdin?.end();
  return promise;
}

/** The value `keys` reaches below `root`, or `undefined` where the path leaves the objects the manifest holds. */
function valueAt(root: Json, ...keys: string[]): Json | undefined {
  let current: Json | undefined = root;
  for (const key of keys) {
    if (!isObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

/** The name of the interface package and the GitHub repository that holds it. */
function interfacePackage(interfaceDirectory: string): InterfacePackage {
  const manifestPath = path.join(interfaceDirectory, "package.json");
  const manifest = parseJson(fs.readFileSync(manifestPath, "utf8"));
  const name = valueAt(manifest, "name");
  const url = valueAt(manifest, "repository", "url");
  const github = isText(url)
    ? /github\.com\/([^/]+)\/([^/]+?)(\.git)?$/.exec(url)
    : null;
  if (!isText(name) || github === null) {
    throw new Error(
      `${manifestPath} must hold a name and a GitHub repository.url.`,
    );
  }
  return { name, owner: github[1], repository: github[2] };
}

/** Whether a manifest of the repository's default branch declares the package. Fetches the tree and the manifests alone. */
async function dependsOn(
  url: string,
  packageName: string,
  checkout: string,
): Promise<boolean> {
  await run("git", [
    "clone",
    "--quiet",
    "--depth=1",
    "--filter=blob:none",
    "--no-checkout",
    url,
    checkout,
  ]);
  const tree = await run(
    "git",
    ["ls-tree", "-r", "--name-only", "HEAD"],
    checkout,
  );
  const manifests = tree
    .split("\n")
    .filter(
      (file) =>
        path.basename(file) === "package.json" &&
        !file.split("/").includes("node_modules"),
    );
  for (const file of manifests) {
    const manifest = parseJson(
      await run("git", ["show", `HEAD:${file}`], checkout),
    );
    if (
      DEPENDENCY_FIELDS.some(
        (field) => valueAt(manifest, field, packageName) !== undefined,
      )
    )
      return true;
  }
  return false;
}

/** The package the key of an override selects, such as `b` for `a>b@^1`. */
function selectedPackage(key: string | undefined): string | undefined {
  const selector = key?.split(">").at(-1);
  return selector?.match(/^(@[^@/]+\/)?[^@]+/)?.[0];
}

/** The key of an indented `<key>:` line, or `undefined` for any other line. */
const keyOf = (line: string): string | undefined =>
  /^\s+["']?([^"'\s:]+)["']?\s*:/.exec(line)?.[1];

/** Gives the package the same override in the `pnpm.overrides` of the root `package.json`, when it has some: pnpm 10 then reads those alone. */
function overrideInManifest(
  checkout: string,
  packageName: string,
  specifier: string,
): void {
  const manifestFile = path.join(checkout, "package.json");
  const manifest = parseJson(fs.readFileSync(manifestFile, "utf8"));
  if (!isObject(manifest) || !isObject(manifest.pnpm)) return;
  const { overrides } = manifest.pnpm;
  if (!isObject(overrides)) return;
  const others = Object.entries(overrides).filter(
    ([key]) => selectedPackage(key) !== packageName,
  );
  manifest.pnpm.overrides = {
    ...Object.fromEntries(others),
    [packageName]: specifier,
  };
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * Points every resolution of the package in the checkout at the tarball, through the `overrides` of its
 * `pnpm-workspace.yaml` and of its root `package.json`: one entry for the package replaces the overrides the
 * checkout already gives it.
 */
function overrideWithTarball(
  checkout: string,
  packageName: string,
  tarball: string,
): void {
  const specifier = `file:${tarball}`;
  overrideInManifest(checkout, packageName, specifier);
  const workspaceFile = path.join(checkout, "pnpm-workspace.yaml");
  const workspace = fs.existsSync(workspaceFile)
    ? fs.readFileSync(workspaceFile, "utf8")
    : "";
  const entry = `${JSON.stringify(packageName)}: ${JSON.stringify(specifier)}`;
  const lines = workspace.split("\n");
  const start = lines.findIndex((line) => /^overrides:\s*$/.test(line));
  if (start === -1) {
    if (/^overrides:/m.test(workspace)) {
      throw new Error(
        `${workspaceFile} writes its overrides inline: write them as a block.`,
      );
    }
    fs.writeFileSync(
      workspaceFile,
      `${workspace.trimEnd()}\noverrides:\n  ${entry}\n`,
    );
    return;
  }
  let end = start + 1;
  while (end < lines.length && /^(\s|$)/.test(lines[end])) end += 1;
  const others = lines
    .slice(start + 1, end)
    .filter((line) => selectedPackage(keyOf(line)) !== packageName);
  const indent = /^(\s+)\S/.exec(lines[start + 1] ?? "")?.[1] ?? "  ";
  lines.splice(start + 1, end - start - 1, `${indent}${entry}`, ...others);
  fs.writeFileSync(workspaceFile, lines.join("\n"));
}

/** Installs the checkout, prepares it as `ci-node.yml` does and runs its `build` and `typecheck` scripts, when it has them. */
async function buildAndTypecheck(checkout: string): Promise<void> {
  await run("pnpm", ["install", "--no-frozen-lockfile"], checkout);
  await run("pnpm", ["run", "--if-present", "checks:prepare"], checkout);
  await run("pnpm", ["run", "--if-present", "build"], checkout);
  await run("pnpm", ["run", "--if-present", "typecheck"], checkout);
}

/**
 * Clones the default branch of the repository and builds it with the package resolved to the tarball. When that
 * fails, builds the same commit as it stands: a consumer that fails there too is already red, and the change is
 * not its cause, so the check warns and passes.
 */
async function checkConsumer(
  url: string,
  packageName: string,
  tarball: string,
  checkout: string,
): Promise<void> {
  await run("git", ["clone", "--quiet", "--depth=1", url, checkout]);
  overrideWithTarball(checkout, packageName, tarball);
  try {
    await buildAndTypecheck(checkout);
  } catch (failure) {
    await run("git", ["reset", "--quiet", "--hard"], checkout);
    await run("git", ["clean", "--quiet", "-fdx"], checkout);
    try {
      await buildAndTypecheck(checkout);
    } catch {
      process.stdout.write(
        `::warning::${path.basename(checkout)} is already red: its default branch fails without this change, so it is not counted.\n`,
      );
      return;
    }
    throw failure;
  }
}

const usage = [
  "Usage:",
  "  interface-consumers.ts discover <interface-directory> <workdir> <repository>...",
  "    prints the JSON array of the repositories, other than the interface's own, whose manifests depend on it",
  "  interface-consumers.ts check <interface-directory> <tarball> <workdir> <repository>",
  "    builds and typechecks the repository with the interface resolved to the tarball",
].join("\n");

const [command, interfaceDirectory, ...rest] = process.argv.slice(2);
if (interfaceDirectory === undefined) throw new Error(usage);
const { name, owner, repository: own } = interfacePackage(interfaceDirectory);
const urlOf = (repository: string): string =>
  `https://github.com/${owner}/${repository}.git`;

if (command === "discover" && rest.length >= 2) {
  const [workdir, ...repositories] = rest;
  const candidates = repositories.filter((repository) => repository !== own);
  const consumers = new Set<string>();
  const queue = candidates.values();
  await Promise.all(
    Array.from({ length: DISCOVER_CONCURRENCY }, async () => {
      for (const repository of queue) {
        const checkout = path.join(workdir, repository);
        if (await dependsOn(urlOf(repository), name, checkout))
          consumers.add(repository);
      }
    }),
  );
  process.stdout.write(
    `${JSON.stringify(candidates.filter((repository) => consumers.has(repository)))}\n`,
  );
} else if (command === "check" && rest.length === 3) {
  const [tarball, workdir, repository] = rest;
  await checkConsumer(
    urlOf(repository),
    name,
    path.resolve(tarball),
    path.join(workdir, repository),
  );
} else {
  throw new Error(usage);
}
