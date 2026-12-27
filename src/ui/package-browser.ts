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
