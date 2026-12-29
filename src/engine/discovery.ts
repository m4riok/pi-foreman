import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import * as api from "../api.ts";
import { PackageSources, type PackageSource } from "../storage/package-sources.ts";
import { Catalog } from "./catalog.ts";
import type { Package, Release } from "./contributors.ts";
import { PromptScope } from "./prompts.ts";

/** A discovery run shares the host API, not the contribution's development copy. */
export class PackageDirectory {
  private readonly loader = createJiti(import.meta.url, {
    moduleCache: false,
    virtualModules: { "@m4riok/pi-foreman": api },
  });

  private async discover(catalog: Catalog, load: () => Promise<{ default: Package }>) {
    const pkg = await PromptScope.load(load);
    const archives: Release[] = [];
    for (const archive of pkg.archives ?? []) archives.push(await PromptScope.load(archive));
    catalog.discover(pkg, archives);
    await setImmediate(); // Let Pi process input before loading the next package.
    return pkg;
  }

  async managed(catalog: Catalog, source: PackageSource) {
    const pkg = await this.discover(catalog, () => this.loader.import(source.entry));
    catalog.managedSources.set(pkg.id, source.spec);
  }

  static async catalog(home: string, downloads: PackageSource[] = [], installed: PackageSource[] = []) {
    const directory = new PackageDirectory();
    const bundled = fileURLToPath(new URL("../bundled/", import.meta.url));
    const catalog = new Catalog(downloads);
    for await (const { entry } of PackageSources.local(bundled)) {
      await directory.discover(catalog, () => import(pathToFileURL(entry).href));
    }
    for await (const { entry } of PackageSources.local(join(home, "contributions"))) {
      await directory.discover(catalog, () => directory.loader.import(entry));
    }
    for (const source of installed) await directory.managed(catalog, source);
    return catalog;
  }
}
