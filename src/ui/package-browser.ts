import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { installPackage, uninstallPackage } from "../engine/packages.ts";
import type { Participation } from "../pi/session.ts";
import { confirmPopup } from "./popup.ts";
import { pick } from "./workflow-entry.ts";

export async function packageBrowser(session: Participation, ctx: ExtensionContext) {
  const { catalog } = session;
  for (;;) {
    const packages = await session.storage(async () => [...catalog.packages.values()].map(pkg => {
      const current = catalog.installed.get(pkg.id);
      const upgrade = current !== undefined && current < pkg.version;
      const status = current === undefined ? "Not installed" : upgrade ? `v${current} → v${pkg.version}` : `Installed · v${current}`;
      return { pkg, current, upgrade, status };
    }));
    const selected = await pick(ctx.ui, "Packages", packages, p => `${p.pkg.name}  ·  ${p.status}`, {
      preview: ({ pkg, current }, theme) => [theme.bold(pkg.name), theme.fg("dim", pkg.id),
        theme.fg("muted", current ? "Manage installed package" : "Workflows start inactive. Activate them in /foreman-workflows.")],
    });
    if (!selected) return;
    const { pkg, current, upgrade } = selected;
    const actions = current === undefined ? ["Install"] : [...upgrade ? ["Upgrade"] : [], "Uninstall"];
    const action = await pick(ctx.ui, pkg.name, actions, a => a);
    if (!action) continue;
    if (action === "Uninstall" && !await confirmPopup(ctx.ui, pkg.name, {
      heading: "Uninstall package?", cancel: "Cancel", confirm: "Uninstall", warning: true,
      message: "Permanently delete all tasks of this package’s task types across projects, including their data and history. Remove package data, fixtures and imported steps from other workflows. Package files remain available for reinstallation.",
    })) continue;
    await session.storage(db => action === "Uninstall" ? uninstallPackage(db, catalog, pkg) : installPackage(db, catalog, pkg));
    await session.refresh(ctx);
  }
}
