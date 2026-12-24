import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Package } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import type { Participation } from "../pi/session.ts";
import { Confirmation } from "./dialog.ts";
import { Display } from "./display.ts";
import { Choices, Picker } from "./picker.ts";

class PackageOption {
  readonly pkg: Package;
  readonly installed?: number;

  constructor(pkg: Package, catalog: Catalog) {
    this.pkg = pkg;
    this.installed = catalog.installed.get(pkg.id);
  }

  get upgrade() { return this.installed !== undefined && this.installed < this.pkg.version; }

  get status() {
    if (this.installed === undefined) return "Not installed";
    return this.upgrade ? `v${this.installed} → v${this.pkg.version}` : "Installed · v" + this.installed;
  }

  get actions() {
    if (this.installed === undefined) return ["Install"];
    return this.upgrade ? ["Upgrade", "Uninstall"] : ["Uninstall"];
  }
}

class PackagePicker extends Picker<PackageOption> {
  readonly title = "Packages";
  protected label(option: PackageOption) { return Display.inline(option.pkg.name + "  ·  " + option.status); }
  protected override preview(option: PackageOption) {
    const help = option.installed ? "Manage installed package" : "Workflows start inactive. Activate them in /foreman-workflows.";
    return [this.theme.bold(option.pkg.name), this.display.dim(option.pkg.id), this.display.muted(help)];
  }
}

export class PackageBrowser {
  readonly command = "foreman-packages";
  readonly description = "Install, upgrade or uninstall Foreman packages";
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  async open(ctx: ExtensionContext) {
    const { workspace } = this.session;
    const { catalog } = workspace;
    for (;;) {
      const options = await workspace.storage(async () =>
        Array.from(catalog.packages.values(), pkg => new PackageOption(pkg, catalog)));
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
