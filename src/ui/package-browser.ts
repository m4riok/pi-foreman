import { setImmediate } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Package } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { PackageDirectory } from "../engine/discovery.ts";
import type { Participation } from "../pi/session.ts";
import type { PackageSource } from "../storage/package-sources.ts";
import { Confirmation } from "./dialog.ts";
import { Display } from "./display.ts";
import { Choices, Picker } from "./picker.ts";
import { Popup } from "./screen.ts";

class PackageLoading extends Popup<void> {
  readonly title = "Packages";
  readonly hint = "";
  private readonly sources: PackageSource[];
  private index = 0;

  constructor(sources: PackageSource[]) {
    super();
    this.sources = sources;
  }

  async load(ctx: ExtensionContext, catalog: Catalog) {
    const closed = this.show(ctx.ui);
    try {
      await setImmediate(); // Pi mounts the overlay after the component factory returns.
      const directory = new PackageDirectory();
      for (const [index, source] of this.sources.entries()) {
        this.index = index;
        this.tui.renderNow();
        await directory.managed(catalog, source);
      }
    } finally {
      this.done();
      await closed;
    }
  }

  protected body() {
    return [`Loading packages… (${this.index + 1}/${this.sources.length})`, this.display.muted(this.sources[this.index].spec)];
  }

  protected input() {}
}

class PackageOption {
  readonly pkg: Package;
  readonly installed?: number;

  constructor(pkg: Package, catalog: Catalog) {
    this.pkg = pkg;
    this.installed = catalog.installed.get(pkg.id);
  }

  get upgrade() { return this.installed !== undefined && this.installed < this.pkg.version; }

  get actions() {
    if (this.installed === undefined) return ["Install"];
    return this.upgrade ? ["Upgrade", "Uninstall"] : ["Uninstall"];
  }
}

class PackagePicker extends Picker<PackageOption> {
  readonly title = "Packages";
  protected label({ pkg, installed, upgrade }: PackageOption) {
    const name = Display.inline(pkg.name) + "  ·  ";
    if (installed === undefined) return name + "Not installed";
    if (upgrade) return name + `v${installed} → v${pkg.version}`;
    return name + this.theme.fg("success", "Installed") + " · v" + installed;
  }
  protected override preview(option: PackageOption, width: number) {
    const help = option.installed ? "Manage installed package" : "Workflows start inactive. Activate them in /foreman-settings → Workflows.";
    return [this.theme.bold(option.pkg.name), ...this.display.preview(option.pkg.description, width), this.display.muted(help)];
  }
}

export class PackageBrowser {
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  async open(ctx: ExtensionContext) {
    const { workspace } = this.session;
    const { catalog } = workspace;
    const pending = catalog.pending;
    if (pending.length) await new PackageLoading(pending).load(ctx, catalog);
    // Keep CLI downloads in sources.json order, regardless of when they were imported.
    const order = new Map(catalog.downloads.map((source, index) => [source.spec, index]));
    const rank = (pkg: Package) => order.get(catalog.managedSources.get(pkg.id) ?? "") ?? -1;
    const packages = [...catalog.packages.values()].sort((a, b) => rank(a) - rank(b));
    for (;;) {
      const options = await workspace.storage(async () => packages.map(pkg => new PackageOption(pkg, catalog)));
      const selected = await new PackagePicker(options).show(ctx.ui);
      if (!selected) return;
      const { pkg } = selected;
      const operation = await new Choices(pkg.name, selected.actions).show(ctx.ui);
      if (!operation) continue;
      if (operation === "Uninstall") {
        const warning = new Confirmation(pkg.name, "Uninstall package?",
          "Permanently delete all tasks of this package’s task types across projects, including their data and history. Remove package data, fixtures and imported steps from other workflows. Package files remain available for reinstallation.", "Uninstall");
        if (!await warning.show(ctx.ui)) continue;
        await workspace.storage(db => workspace.packages.uninstall(db, pkg));
      } else await workspace.storage(db => workspace.packages.install(db, pkg));
      await this.session.refresh(ctx);
    }
  }
}
