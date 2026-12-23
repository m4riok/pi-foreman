import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { Type } from "typebox";
import { Artifact, prompt, type Context, type Step, type ToolCall } from "../../api.ts";
import { artifactTools, type ImplementationPlan } from "./artifacts.ts";
import { ref } from "./ids.ts";
import type { Change, Discrepancy } from "./git.ts";
import { implementationFeatures, inspectTree, intervalMs, monitoring, type Implementation } from "./implementation.ts";
import { byId, detail } from "./questionnaire.ts";
import { readOnly, text, tool, workerControls, workerLaunches } from "./tools.ts";

interface Occurrence extends Discrepancy {
  id: string;
  tree: string;
  present: boolean;
  response: "PENDING" | "ACKNOWLEDGED" | "NOT_MINE";
  explanation?: string;
  action?: string;
}
export interface Monitored extends Implementation { deviations: Occurrence[] }

export class DeviationHistory extends Artifact<Monitored> {
  override readonly exposed = false;
  content!: Occurrence[];
  load(state: Monitored) { this.content = structuredClone(state.deviations); }
  save(state: Monitored) { state.deviations = this.content; }
}

const history = (ctx: Context<Monitored>) => ctx.artifacts.get<DeviationHistory>("deviation-history");

export function record(history: Occurrence[], tree: string, changes: Discrepancy[]) {
  const live = history.filter(o => o.tree === tree && o.present);
  const same = (a: Discrepancy, b: Discrepancy) => a.path === b.path && a.operation === b.operation && a.destination === b.destination;
  for (const previous of live) previous.present = changes.some(c => same(previous, c));
  for (const change of changes) {
    if (!live.some(o => same(o, change))) history.push({ ...change, id: randomUUID(), tree, present: true, response: "PENDING" });
  }
}

export function pending(ctx: Context<Monitored>) {
  return monitoring(ctx) ? history(ctx).content.filter(o => o.response === "PENDING") : [];
}
const acknowledge = "foreman_acknowledge";
const guidance = "Investigate and consult existing workers. Answer for your whole delegation tree with foreman_acknowledge for each ID: ACKNOWLEDGED requires an explanation and intended corrective action; NOT_MINE requires the basis for concluding neither you nor your workers made the change. Implementation, delegation of implementation and implementation completion remain blocked until all responses are recorded. Acknowledgement is not approval or resolution.";
const investigation = new Set([...readOnly, acknowledge, "foreman_artifacts", "foreman_scratchpad", "foreman_active_review",
  ...workerControls]);

function allowed(call: ToolCall, canRestrictWorkers: boolean) {
  if (investigation.has(call.name)) return true;
  if (call.name === "intercom") return !call.input.openProjectPaneIfMissing &&
    ["status", "list", "list-cwd", "pending", "reply", "send", "ask"].includes(String(call.input.action));
  return canRestrictWorkers && workerLaunches.includes(call.name);
}

function describe(change: Change) {
  return `${change.operation} ${change.path}${change.destination ? ` → ${change.destination}` : ""}`;
}

function pendingMessage(ctx: Context<Monitored>, items: Occurrence[]) {
  const lines = items.map(o => `${o.id}: ${describe(o)}: ${o.discrepancy}`);
  return `${lines.join("\n")}\n${ctx.prompt("blocked")}`;
}

export function blocked(ctx: Context<Monitored>, call: ToolCall) {
  const items = pending(ctx);
  if (!items.length || allowed(call, isAbsolute(ctx.toolSource?.("subagent") ?? ""))) return;
  return pendingMessage(ctx, items);
}

function inspect(ctx: Context<Monitored>, event: "entry" | "tick" | "advance" | ToolCall) {
  return inspectTree(ctx, event, (tree, changes) => {
    const doc = history(ctx);
    record(doc.content, tree, changes);
    ctx.artifacts.save(doc);
  });
}

async function advance(ctx: Context<Monitored>) {
  const { missing } = await inspect(ctx, "advance");
  const incomplete = ctx.artifacts.get<ImplementationPlan>("plan").incomplete();
  const unanswered = pending(ctx);
  const issues: string[] = [];
  if (incomplete.length) issues.push(`Incomplete steps: ${incomplete.join(", ")}`);
  for (const file of missing) issues.push(`${file.id}: missing ${describe(file)}`);
  if (unanswered.length) issues.push(pendingMessage(ctx, unanswered));
  if (issues.length) return { message: `FOREMAN — Cannot advance\n\n${issues.join("\n")}` };
  return { success: true };
}

export function implementationStep(): Step<Monitored> {
  const work = implementationFeatures();
  const notes = artifactTools();
  return {
    ...work, name: "Implementation", advancement: "automatic", routes: true, routingId: ref("implementation"),
    artifacts: { "deviation-history": DeviationHistory },
    workerTools: ctx => pending(ctx).length ? [...readOnly, "subagent"] : undefined,
    description: "Follow the approved plan and report progress by step. The owner can return to Planning or advance after progress, file and deviation checks.",
    actions: {
      advance: { label: "Advance", announceMessage: true, run: advance },
      ...work.actions,
    },
    prompts: { ...notes.prompts, blocked: prompt(guidance) }, intervalMs, deny: blocked,
    observe: async (ctx, event) => (await inspect(ctx, event)).changed,
    status(ctx) {
      const live = history(ctx).content.filter(o => o.present && o.response !== "NOT_MINE");
      return monitoring(ctx) && live.length ? `⚠ ${live.map(o => `${o.response} ${o.path}`).join(", ")}` : "";
    },
    pages: ctx => [{ label: "Deviation history", description: "Observed changes and the responses to them.", content: detail(history(ctx).content) }],
    tools: {
      ...notes.tools, ...work.tools,
      [acknowledge]: tool("Record a response to one pending deviation for your delegation tree.", Type.Object({
        id: text, response: Type.Union([Type.Literal("ACKNOWLEDGED"), Type.Literal("NOT_MINE")]),
        explanation: text, action: Type.Optional(text),
      }), (ctx, input) => {
        const item = byId(pending(ctx), input.id);
        if (input.response === "ACKNOWLEDGED" && !input.action) throw new Error("Describe the intended corrective action");
        item.response = input.response;
        item.explanation = input.explanation;
        item.action = input.action;
        ctx.artifacts.save(history(ctx));
        return { message: `${pending(ctx).length} pending` };
      }, ctx => pending(ctx).length > 0),
    },
  };
}
