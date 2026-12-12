import { withExportDirectory } from "./export-directory.mjs";
import { starterFile, templateNotice } from "./scope-starter-license.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const producer = await realpath(fileURLToPath(new URL("../", import.meta.url)));
assert.match(process.version, /^v24\./, "Use Node 24.19 or newer within major 24");
assert(Number(process.versions.node.split(".")[1]) >= 19, "Use Node 24.19 or newer");
assert.equal(process.argv.length, 3, "Usage: node scripts/create-starter.mjs <new-directory>");
await import("./audit-boundary.mjs");
const receipt = await withExportDirectory(producer, process.argv[2], async (destination, { createChild, assertOwned, expectFiles }) => {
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
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const archive = "vendor/" + packed.filename;
  const sha256 = digest(await readFile(join(destination, archive)));
  expectFiles({ [archive]: sha256 });
  async function writeSource(name, bytes) {
    const target = join(destination, name);
    await mkdir(dirname(target), { recursive: true });
    expectFiles({ [name]: digest(bytes) });
    await writeFile(target, bytes, { flag: "wx" });
  }

  const library = "file:" + archive;
  for (const file of source.filter(file => file.startsWith("starter/"))) {
    const bytes = await readFile(join(producer, file));
    const [name, contents] = starterFile(file.slice("starter/".length), bytes, library);
    await writeSource(name, contents);
  }
  await writeSource("licenses/template/README.md", templateNotice);
  expectFiles(["package-lock.json"]);
  execFileSync(
    npm,
    [...prefix, "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      cwd: destination,
      stdio: "inherit",
    },
  );
  await assertOwned();
  await writeSource(".gitignore", "node_modules/\ndist/\n.astro/\n");
  await writeSource(
    "STARTER-DELIVERY.json",
    JSON.stringify(
      {
        library,
        sha256,
        publication: "unpublished candidate; preserve exact archive and lockfile",
        install: "npm ci",
        check: "npm run check",
        build: "npm run build",
      },
      null,
      2,
    ) + "\n",
  );
  return { destination, sha256, next: "npm ci, npm run check, npm run build, npm run dev" };
});
console.log(JSON.stringify(receipt, null, 2));
