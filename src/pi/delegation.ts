import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { SessionHost } from "../api.ts";
import type { Activity } from "../engine/execution.ts";

interface Ceiling { allowedTools: string[] }
interface Handle { update(value: Ceiling): void; dispose(): void }
interface CeilingAPI {
  registerSubagentCapabilityCeiling(options: { sessionId: string; source: string; ceiling: Ceiling }): Handle;
}

/** Resolve from the registered provider, which need not share Foreman's node_modules. */
export function delegation(host: SessionHost) {
  let handle: Handle | undefined;
  function dispose() {
    handle?.dispose();
    handle = undefined;
  }
  return {
    update({ step, ctx }: Activity, original: string[]) {
      const tools = step?.workerTools ? step.workerTools(ctx) : step?.selection?.(ctx, original);
      if (!tools) return dispose();
      const ceiling = { allowedTools: [...new Set(tools)] };
      if (handle) return handle.update(ceiling);
      const source = host.toolSource("subagent");
      if (!source || !isAbsolute(source)) return;
      const api: CeilingAPI = createRequire(source)("pi-subagents/capability-ceiling");
      handle = api.registerSubagentCapabilityCeiling({ sessionId: host.id, source: "pi-foreman", ceiling });
    },
    dispose,
  };
}
