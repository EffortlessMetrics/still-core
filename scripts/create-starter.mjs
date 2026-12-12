import { withExportDirectory } from "./export-directory.mjs";
import { scopeStarterLicense } from "./scope-starter-license.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const producer = await realpath(fileURLToPath(new URL("../", import.meta.url)));
assert.match(process.version, /^v24\./, "Use Node 24.19 or newer within major 24");
assert(Number(process.versions.node.split(".")[1]) >= 19, "Use Node 24.19 or newer");
assert.equal(process.argv.length, 3, "Usage: node scripts/create-starter.mjs <new-directory>");
await import("./audit-boundary.mjs");
await withExportDirectory(producer, process.argv[2], async (destination, { createChild, assertOwned, expectFiles }) => {
  await createChild("vendor");
  const npm = process.platform === "win32" ? process.execPath : "npm";
  const prefix =
    process.platform === "win32"
      ? [join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")]
      : [];
  const packed = JSON.parse(
    execFileSync(
      npm,
      [
        ...prefix,
        "pack",
        "--ignore-scripts",
        "--json",
        "--pack-destination",
        join(destination, "vendor"),
      ],
      {
        cwd: join(producer, "packages/still"),
        encoding: "utf8",
      },
    ),
  )[0];
  await assertOwned();
  const source = JSON.parse(await readFile(join(producer, "source-files.json"), "utf8"));
  const expected = source
    .filter((file) => file.startsWith("packages/still/"))
    .map((file) => file.slice("packages/still/".length))
    .sort();
  assert.deepEqual(
    packed.files.map((file) => file.path).sort(),
    expected,
    "Only reviewed package files may be delivered",
  );
  const starter = source.filter((file) => file.startsWith("starter/"));
  expectFiles(starter.map(file => file.slice("starter/".length)));
  expectFiles(["vendor/" + packed.filename, "package-lock.json", ".gitignore", "STARTER-DELIVERY.json"]);
  expectFiles(["LICENSE", "LICENSE-MIT", "LICENSE-APACHE", "README.md"], "licenses/template/");
  for (const file of starter) {
    const target = join(destination, file.slice("starter/".length));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(producer, file), target, constants.COPYFILE_EXCL);
  }
  await scopeStarterLicense(destination);
  const manifest = JSON.parse(await readFile(join(destination, "package.json"), "utf8"));
  manifest.dependencies["@effortlessmetrics/still"] = `file:vendor/${packed.filename}`;
  await writeFile(join(destination, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  execFileSync(
    npm,
    [...prefix, "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      cwd: destination,
      stdio: "inherit",
    },
  );
  await assertOwned();
  const sha256 = createHash("sha256")
    .update(await readFile(join(destination, "vendor", packed.filename)))
    .digest("hex");
  await writeFile(join(destination, ".gitignore"), "node_modules/\ndist/\n.astro/\n", { flag: "wx" });
  await writeFile(
    join(destination, "STARTER-DELIVERY.json"),
    JSON.stringify(
      {
        library: manifest.dependencies["@effortlessmetrics/still"],
        sha256,
        publication: "unpublished candidate; preserve exact archive and lockfile",
        install: "npm ci",
        check: "npm run check",
        build: "npm run build",
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  console.log(
    JSON.stringify(
      { destination, sha256, next: "npm ci, npm run check, npm run build, npm run dev" },
      null,
      2,
    ),
  );
});
