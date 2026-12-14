import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { Snapshot } from "../pi/session.ts";

export function status(ui: ExtensionUIContext, view?: Snapshot): void {
  if (!view) {
    ui.setStatus("foreman", undefined);
    ui.setWidget("foreman", undefined);
    return;
  }
  const { task, active, workflow } = view;
  const details = active.features.map(f => f.status?.(active.ctx)).filter(Boolean);
  ui.setStatus("foreman", `Foreman · ${active.ctx.phase}`);
  const line = [workflow.name, task.title, active.step.name, ...details].join(" · ");
  ui.setWidget("foreman", () => ({ render: width => [truncateToWidth(line, width)], invalidate() {} }));
}
