import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configurations } from "../engine/configurations.ts";
import { available } from "../engine/execution.ts";
import type { Participation, Snapshot } from "../pi/session.ts";
import { pick, workflowInput } from "./workflow-entry.ts";

export async function start(session: Participation, ctx: ExtensionContext) {
  const choices = await session.storage(async db => [...(await configurations(db, session.catalog)).values()].filter(c => c.active));
  const selected = await pick(ctx.ui, "Choose an active workflow", choices, c => `${c.workflow.name}  ·  ${c.workflow.id}`);
  if (!selected) return;
  const title = await workflowInput(ctx.ui, "Task title");
  if (!title) return;
  const description = await workflowInput(ctx.ui, "Task description", "", true);
  if (description === undefined) return;
  await session.start(ctx, selected.workflow.id, title, description);
}

export function actions({ active, task }: Snapshot) {
  const result = new Map<string, string>();
  if (active.navigation) {
    result.set(`Advance to ${active.navigation.next}`, "advance-phase");
    if (active.navigation.repeatStep) result.set(`Repeat ${active.navigation.phase}`, "repeat-phase");
  } else if (task.waiting) result.set("Advance step", "advance-step");
  else for (const [id, action] of Object.entries(active.actions ?? {})) {
    if (!action.panelOnly && available(active.ctx, action)) result.set(action.label, id);
  }
  return result;
}
