import { isAbsolute } from "node:path";
import { OwnerAction, Step, type Context, type Observation, type StepContext, type ToolCall } from "../../../../api.ts";
import { Coding } from "../identity.ts";
import { Worktree, type Baseline, type Change } from "../git.ts";
import { DeviationHistory } from "../artifacts/deviation-history.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import type { ReviewReport } from "../artifacts/review-report.ts";
import { Instruction } from "../prompts/instruction.ts";
import { ImplementationText } from "../prompts/implementation.ts";
import { ReturnTo, Tools } from "./controls.ts";

export interface Work { baselines: Baseline[] }

class Monitor {
  private readonly blocked = new Instruction("implementation.blocked", ImplementationText.blockedPrompt);
  private readonly investigation = new Set([
    ...Tools.reading, ...Tools.workers, "foreman_deviation-history_acknowledge", "foreman_questionnaire_read",
    "foreman_plan_read", "foreman_prd_read", "foreman_scratchpad_read", "foreman_scratchpad_write", "foreman_review_read",
  ]);

  enabled(ctx: Context) { return ctx.settings.monitor === true && !!ctx.tree; }
  pending(ctx: Context) {
    if (!this.enabled(ctx)) return false;
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    return history.pending.length > 0;
  }

  async inspect(ctx: Context<Work>, event: Observation | "advance") {
    if (!this.enabled(ctx)) return [];
    const tree = ctx.tree!;
    const git = new Worktree(tree);
    let base = ctx.state.baselines.find(b => b.tree === tree);
    if (!base) {
      base = await git.baseline();
      ctx.state.baselines.push(base);
    }
    if (event !== "tick" && event !== "advance") return [];
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const result = await git.inspect(base, questionnaire.book.files);
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    await history.observe(tree, result.deviations);
    return result.missing;
  }

  describe(change: Change) {
    return change.operation + " " + [change.path, change.destination].filter(Boolean).join(" → ");
  }

  message(ctx: Context) {
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    const lines = history.pending.map(item =>
      item.id + ": " + this.describe(item) + ": " + item.discrepancy);
    return [...lines, ctx.render(this.blocked)].join("\n");
  }

  deny(ctx: Context, call: ToolCall) {
    if (!this.pending(ctx) || this.investigation.has(call.name)) return;
    if (call.name === "intercom" && !call.input.openProjectPaneIfMissing) return;
    if (Tools.launches.includes(call.name) && isAbsolute(ctx.toolSource("subagent") ?? "")) return;
    return this.message(ctx);
  }
}

class FinishImplementation extends OwnerAction<Work> {
  readonly label = "Advance";
  override readonly announceMessage = true;
  private readonly monitor: Monitor;
  constructor(monitor: Monitor) { super(); this.monitor = monitor; }

  async run(ctx: StepContext<Work>) {
    const missing = await this.monitor.inspect(ctx, "advance");
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    const incomplete = plan.incomplete();
    const errors = missing.map(file => file.id + ": missing " + this.monitor.describe(file));
    if (incomplete.length) errors.unshift("Incomplete steps: " + incomplete.join(", "));
    if (this.monitor.pending(ctx)) errors.push(this.monitor.message(ctx));
    if (errors.length) return "FOREMAN — Cannot advance\n\n" + errors.join("\n");
    ctx.complete();
  }
}

export class Implementation extends Step<Work> {
  readonly name = "Implementation";
  readonly description = "Follow the approved plan and report progress by step. The owner can return to Planning or advance after progress, file and deviation checks.";
  readonly routingId = Coding.implementation;
  readonly routes = true;
  readonly guidance = new Instruction("implementation.guidance", ImplementationText.implementation);
  readonly artifacts = { "deviation-history": DeviationHistory };
  readonly usage = {
    questionnaire: { scopes: ["READ"] }, plan: {}, prd: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["READ"] }, "deviation-history": {},
  } as const;
  readonly settings = {
    monitor: { label: "Git deviation monitoring", initial: true },
    interval: { label: "Git check interval (seconds)", initial: 60 },
  };
  private readonly monitor = new Monitor();
  readonly actions = {
    advance: new FinishImplementation(this.monitor),
    planning: new ReturnTo("discussion", "Return to Planning"),
  };

  enter(ctx: StepContext<Work>) { ctx.free(); }
  resume(ctx: StepContext<Work>) { ctx.free(); }

  intervalMs(ctx: Context<Work>) {
    if (this.monitor.enabled(ctx)) return Number(ctx.settings.interval) * 1000;
  }

  workerTools(ctx: Context<Work>) {
    if (this.monitor.pending(ctx)) return [...Tools.reading, "subagent"];
  }

  deny(ctx: Context<Work>, call: ToolCall) { return this.monitor.deny(ctx, call); }

  async observe(ctx: Context<Work>, event: Observation) {
    for (const id of Object.keys(this.usage)) await ctx.artifacts.find(id)?.read();
    const plan = ctx.artifacts.find("plan");
    plan?.disableWriteTools();
    plan?.enableTool("progress");
    const review: ReviewReport | undefined = ctx.artifacts.find("review");
    if (review?.hasFindings()) review.enableTool("read");
    else review?.disableTool("read");
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    if (this.monitor.enabled(ctx)) history.enableWriteTools();
    else history.disableWriteTools();
    await this.monitor.inspect(ctx, event);
  }

  status(ctx: Context<Work>) {
    if (!this.monitor.enabled(ctx)) return "";
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    return history.status;
  }

  async pages(ctx: Context<Work>) {
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    return [await history.page()];
  }
}
