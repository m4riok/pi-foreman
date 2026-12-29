import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import * as api from "../api.ts";
import { PackageSources } from "../storage/package-sources.ts";
import { Catalog } from "./catalog.ts";
import type { Package, Release } from "./contributors.ts";
import { PromptScope } from "./prompts.ts";

/** A discovery run shares the host API, not the contribution's development copy. */
export class PackageDirectory {
  private static async discover(catalog: Catalog, load: () => Promise<{ default: Package }>) {
    const pkg = await PromptScope.load(load);
    const archives: Release[] = [];
    for (const archive of pkg.archives ?? []) archives.push(await PromptScope.load(archive));
    catalog.discover(pkg, archives);
    await setImmediate(); // Let Pi process input before loading the next package.
    return pkg;
  }

  static async catalog(home: string) {
    const loader = createJiti(import.meta.url, {
      moduleCache: false,
      virtualModules: { "@m4riok/pi-foreman": api },
    });
    const bundled = fileURLToPath(new URL("../bundled/", import.meta.url));
    const catalog = new Catalog();
    for await (const { entry } of PackageSources.local(bundled)) {
      await this.discover(catalog, () => import(pathToFileURL(entry).href));
    }
    const external = (entry: string) => this.discover(catalog, () => loader.import(entry));
    for await (const { entry } of PackageSources.local(join(home, "contributions"))) await external(entry);
    const sources = await PackageSources.load(home);
    for (const source of sources.entries) {
      const pkg = await external(source.entry);
      catalog.managedSources.set(pkg.id, source.spec);
    }
    return catalog;
  }
}
