import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import * as api from "../api.ts";
import { PackageSources } from "../storage/package-sources.ts";
import { Catalog } from "./catalog.ts";
import type { Package, Release } from "./contributors.ts";
import { PromptScope } from "./prompts.ts";

/** A discovery run shares the host API, not the contribution's development copy. */
export class PackageDirectory {
  private static async *entries(path: string) {
    const files = await readdir(path, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return [];
      throw cause;
    });
    for (const file of files) {
      const target = join(path, file.name);
      const entry = file.isSymbolicLink() ? await realpath(target) : target;
      const directory = file.isSymbolicLink() ? (await stat(entry)).isDirectory() : file.isDirectory();
      if (directory) yield join(entry, "index.ts");
      else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) yield entry;
    }
  }

  private static async discover(catalog: Catalog, load: () => Promise<{ default: Package }>) {
    const pkg = await PromptScope.load(load);
    const archives: Release[] = [];
    for (const archive of pkg.archives ?? []) archives.push(await PromptScope.load(archive));
    catalog.discover(pkg, archives);
    return pkg;
  }

  static async catalog(home: string) {
    const loader = createJiti(import.meta.url, {
      moduleCache: false,
      virtualModules: { "@m4riok/pi-foreman": api },
    });
    const bundled = fileURLToPath(new URL("../bundled/", import.meta.url));
    const catalog = new Catalog();
    for await (const entry of this.entries(bundled)) {
      await this.discover(catalog, () => import(pathToFileURL(entry).href));
    }
    const external = (entry: string) => this.discover(catalog, () => loader.import(entry));
    for await (const entry of this.entries(join(home, "contributions"))) await external(entry);
    const sources = await PackageSources.load(home);
    for (const source of sources.entries) {
      const pkg = await external(source.entry);
      catalog.managedSources.set(pkg.id, source.spec);
    }
    return catalog;
  }
}
