import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { Database } from "../storage/database.ts";
import { foremanHome } from "../storage/home.ts";
import { PackageSource, PackageSources } from "../storage/package-sources.ts";
import { Download } from "./download.ts";

export class Cli {
  async run([command, spec, ...extra]: string[]) {
    const sources = await PackageSources.load(foremanHome);
    if (!extra.length && command === "install" && spec) {
      if (sources.entries.some(entry => entry.spec === spec)) {
        throw new Error(`Already downloaded. Use foreman upgrade ${spec}`);
      }
      const source = new PackageSource(foremanHome, spec);
      await new Download(source).install();
      await sources.add(source);
      console.log(`Downloaded ${spec}. Reload Pi and choose Install in /foreman-settings → Packages.`);
    } else if (!extra.length && command === "upgrade") {
      for (const source of spec ? [sources.get(spec)] : sources.entries) {
        await new Download(source).upgrade();
        console.log(`Updated ${source.spec}. Reload Pi and check /foreman-settings → Packages for upgrades.`);
      }
    } else if (!extra.length && command === "remove" && spec) {
      const source = sources.get(spec);
      await this.requireUninstalled(source);
      await rm(source.directory, { recursive: true });
      await sources.remove(source);
      console.log(`Removed ${spec}. Reload Pi to refresh Packages.`);
    } else {
      throw new Error("Usage: foreman install <source> | upgrade [source] | remove <source>\nSource: npm:package-name, git:host/owner/repository or git:user@host:owner/repository.git");
    }
  }

  private async requireUninstalled(source: PackageSource) {
    const database = new Database(foremanHome);
    if (!existsSync(database.directory)) return;
    const [installed] = await database.access(db => db.query<[string[]]>(
      "SELECT VALUE key FROM installation WHERE source = $source LIMIT 1", { source: source.spec },
    ));
    if (installed.length) {
      throw new Error(`${source.spec} is installed in Foreman. Uninstall it through /foreman-settings → Packages first.`);
    }
  }
}
