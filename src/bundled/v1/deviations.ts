import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { Type } from "typebox";
import type { Context, Step, ToolCall } from "../../api.ts";
import { implementation, review } from "./coding.ts";
import type { Discrepancy } from "./git.ts";
import { completion, incomplete, inspectTree, intervalMs, monitoring, type Implementation } from "./implementation.ts";
import { byId, detail } from "./questionnaire.ts";
import { empty, investigationTools, launchCheck, readOnly, text, tool } from "./tools.ts";

interface Occurrence extends Discrepancy {
  id: string;
  tree: string;
  present: boolean;
  response: "PENDING" | "ACKNOWLEDGED" | "NOT_MINE";
  explanation?: string;
  action?: string;
}
export interface Monitored extends Implementation { deviations: Occurrence[] }
export function record(history: Occurrence[], tree: string, changes: Discrepancy[]) {
  const live = history.filter(o => o.tree === tree && o.present);
  const same = (a: Discrepancy, b: Discrepancy) => a.path === b.path && a.operation === b.operation && a.destination === b.destination;
  for (const previous of live) previous.present = changes.some(c => same(previous, c));
  for (const change of changes) {
    if (!live.some(o => same(o, change))) history.push({ ...change, id: randomUUID(), tree, present: true, response: "PENDING" });
  }
}

function pending(ctx: Context<Monitored>) {
  return monitoring(ctx) ? ctx.state.deviations.filter(o => o.response === "PENDING") : [];
}
export function workerTools(ctx: Context<Monitored>) {
  if (ctx.phase === implementation && pending(ctx).length) return readOnly;
  return investigationTools(ctx);
}

const acknowledge = "foreman_acknowledge";
const guidance = "Investigate and consult existing workers. Answer for your whole delegation tree with foreman_acknowledge for each ID: ACKNOWLEDGED requires an explanation and intended corrective action; NOT_MINE requires the basis for concluding neither you nor your workers made the change. Implementation, delegation of implementation and implementation completion remain blocked until all responses are recorded. Acknowledgement is not approval or resolution.";
const investigation = new Set([...readOnly, acknowledge, "foreman_artifacts", "foreman_scratchpad", "foreman_active_review",
  "subagents_enable", "subagent_supervisor", "bg_wait"]);

function allowed(call: ToolCall, canRestrictWorkers: boolean) {
  if (investigation.has(call.name)) return true;
  if (call.name === "intercom") return !call.input.openProjectPaneIfMissing &&
    ["status", "list", "list-cwd", "pending", "reply", "send", "ask"].includes(String(call.input.action));
  if (call.name === "subagent") {
    if (["status", "list", "guide", "steer", "cancel"].includes(String(call.input.action))) return true;
    return canRestrictWorkers && !call.input.action;
  }
  return false;
}

export function blocked(ctx: Context<Monitored>, call: ToolCall) {
  const items = pending(ctx);
  if (!items.length || launchCheck(ctx, call.name) || allowed(call, isAbsolute(ctx.toolSource?.("subagent") ?? ""))) return;
  const lines = items.map(o => `${o.id}: ${o.operation} ${o.path}${o.destination ? ` → ${o.destination}` : ""}: ${o.discrepancy}`);
  return `${lines.join("\n")}\n${ctx.prompt("blocked")}`;
}

export function implementationStep(): Step<Monitored> {
  return {
    name: "Implementation", phase: implementation, outcomes: ["amend", "review", "continue"],
    prompts: { blocked: guidance }, intervalMs, deny: blocked,
    observe: (ctx, event) => inspectTree(ctx, event, (tree, changes) => record(ctx.state.deviations, tree, changes)),
    status(ctx) {
      const live = ctx.state.deviations.filter(o => o.present && o.response !== "NOT_MINE");
      return monitoring(ctx) && live.length ? `⚠ ${live.map(o => `${o.response} ${o.path}`).join(", ")}` : "";
    },
    display: ctx => ({ "Deviation history": detail(ctx.state.deviations) }),
    tools: {
      [acknowledge]: tool("Record a response to one pending deviation for your delegation tree.", Type.Object({
        id: text, response: Type.Union([Type.Literal("ACKNOWLEDGED"), Type.Literal("NOT_MINE")]),
        explanation: text, action: Type.Optional(text),
      }), (ctx, input) => {
        const item = byId(pending(ctx), input.id);
        if (input.response === "ACKNOWLEDGED" && !input.action) throw new Error("Describe the intended corrective action");
        item.response = input.response;
        item.explanation = input.explanation;
        item.action = input.action;
        return { message: `${pending(ctx).length} pending` };
      }, ctx => pending(ctx).length > 0),
      [completion]: tool("Request implementation completion, not task closure.", empty, ctx => {
        const reason = blocked(ctx, {name: completion, input:{}});
        if (reason) return { message: reason };
        const missing = incomplete(ctx.state);
        if (missing.length) return { message: `Incomplete steps: ${missing.join(", ")}` };
        const auto = ctx.enabled.has(review) && ctx.settings.autoReview;
        return { message: "Implementation complete", outcome: auto ? "review" : "continue" };
      }),
    },
  };
}
