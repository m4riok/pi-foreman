import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Catalog } from "./catalog.ts";
import type { Package, Release } from "./contributors.ts";
import { PromptScope } from "./prompts.ts";

/** Each directory contributes independent entry modules, never a shared registration script. */
export class PackageDirectory {
  private readonly path: string;

  constructor(path: string) { this.path = path; }

  async *packages() {
    const files = await readdir(this.path, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return [];
      throw cause;
    });
    for (const file of files) {
      const entry = file.isDirectory() ? join(file.name, "index.ts") : file.name;
      if (!entry.endsWith(".ts") || entry.endsWith(".d.ts")) continue;
      const url = pathToFileURL(join(this.path, entry)).href;
      const pkg = await PromptScope.load<Package>(() => import(url));
      const archives: Release[] = [];
      for (const load of pkg.archives ?? []) archives.push(await PromptScope.load(load));
      yield { pkg, archives };
    }
  }

  static async catalog(home: string) {
    const bundled = fileURLToPath(new URL("../bundled/", import.meta.url));
    const catalog = new Catalog();
    for (const path of [bundled, join(home, "contributions")]) {
      for await (const { pkg, archives } of new PackageDirectory(path).packages()) catalog.discover(pkg, archives);
    }
    return catalog;
  }
}
