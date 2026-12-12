import { withExportDirectory } from "./export-directory.mjs";
import { starterFile, templateNotice } from "./scope-starter-license.mjs";
import assert from "node:assert/strict";
import { prepareStarterPackage } from "./starter-package.mjs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { sha256 as digest } from "./upgrade-fixture.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const producer = await realpath(fileURLToPath(new URL("../", import.meta.url)));
assert.match(process.version, /^v24\./, "Use Node 24.19 or newer within major 24");
assert(Number(process.versions.node.split(".")[1]) >= 19, "Use Node 24.19 or newer");
assert.equal(process.argv.length, 3, "Usage: node scripts/create-starter.mjs <new-directory>");
await import("./audit-boundary.mjs");
const receipt = await withExportDirectory(producer, process.argv[2], async (destination, { createChild, assertOwned, expectFiles }) => {
  await createChild("vendor");
  const source = JSON.parse(await readFile(join(producer, "source-files.json"), "utf8"));
  const { library, archive, archiveBytes, manifest, lock } = await prepareStarterPackage(source);
  await assertOwned();
  const sha256 = digest(archiveBytes);

  async function writeSource(name, bytes) {
    const target = join(destination, name);
    expectFiles({ [name]: digest(bytes) });
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: "wx" });
  }

  await writeSource(archive, archiveBytes);
  await writeSource("package.json", manifest);
  for (const file of source.filter(file => file.startsWith("starter/") && file !== "starter/package.json")) {
    const bytes = await readFile(join(producer, file));
    const [name, contents] = starterFile(file.slice("starter/".length), bytes, library);
    await writeSource(name, contents);
  }
  await writeSource("licenses/template/README.md", templateNotice);
  await writeSource("package-lock.json", lock);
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
