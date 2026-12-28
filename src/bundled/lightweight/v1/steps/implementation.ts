import { isAbsolute } from "node:path";
import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type ToolCall } from "../../../../api.ts";
import { Worktree, type Baseline, type Change } from "../git.ts";
import { DeviationHistory } from "../artifacts/deviation-history.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import type { ReviewReport } from "../artifacts/review-report.ts";

export interface Work { baselines: Baseline[] }

class Monitor {
  private readonly blocked = new TextPrompt(
    "Investigate and consult existing workers. Answer for your whole delegation tree with foreman_deviation-history_acknowledge for each ID: ACKNOWLEDGED requires an explanation and intended corrective action; NOT_MINE requires the basis for concluding neither you nor your workers made the change. Implementation, delegation of implementation and implementation completion remain blocked until all responses are recorded. Acknowledgement is not approval or resolution.",
  ).register({ key: "lightweight.implementation.blocked", name: "Blocked Operation", group: "Implementation" });
  private readonly investigation = new Set([
    "read", "grep", "find", "ls", "codemode",
    "subagent_agents", "subagent_status", "subagent_steer", "subagent_stop", "subagent_wait", "subagent_reply",
    "foreman_deviation-history_acknowledge", "foreman_questionnaire_read",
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
    if (["subagent", "subagent_workflow"].includes(call.name) && isAbsolute(ctx.toolSource("subagent") ?? "")) return;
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
    ctx.logging.task.log("Completed Implementation");
  }
}

class ReturnToPlanning extends OwnerAction {
  readonly label = "Return to Planning";
  run(ctx: StepContext) { ctx.routeTo!("lightweight@1/discussion", true); }
}

export class Implementation extends Step<Work> {
  readonly name = "Implementation";
  readonly description = "Follow the approved plan and report progress by step. The owner can return to Planning or advance after progress, file and deviation checks.";
  readonly routingId = "lightweight@1/implementation";
  readonly routes = true;
  readonly guidance = new TextPrompt(
    `Read the approved Questionnaire, Implementation Plan, current progress and PRD when present with foreman_questionnaire_read, foreman_plan_read and foreman_prd_read when available. Follow the Plan. Stay within the approved mechanisms and file operations, preserve existing behavior as specified, and verify each step against its criteria.
If foreman_review_read is available, retrieve and examine the review findings before resuming work. Findings do not authorize changes beyond the approved scope.
Report each step by its Plan ID with foreman_plan_progress (done: true after verification, false to reopen), including delegated work. If todo is available, also create and maintain matching todos for user-facing progress. This never replaces foreman_plan_progress.
If the scope needs revision, explain why and ask the owner to choose Return to Planning. When finished, report the results and verification to the owner. Only the owner can select Advance in /foreman.
After revisions, pending means reassess, not reimplement. Inspect existing work first, keep valid code, modify only what no longer fits, and add only missing work. Verify against the revised criteria before reporting completion. No edit is needed if the existing implementation already satisfies them. Communicate revisions to workers before resuming.
You coordinate delegated work. Give each worker relevant task context, instructions, approved boundaries and architectural decisions. Report results and progress yourself. Investigate and answer for deviations throughout your delegation tree. Delegate only work permitted in this activity.`,
  ).register({ key: "lightweight.implementation.guidance", name: "Implementation Guidance", group: "Implementation" });
  readonly artifacts = { "deviation-history": DeviationHistory };
  readonly usage = {
    questionnaire: { scopes: ["READ"] }, plan: {}, prd: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["READ"] }, "deviation-history": {},
  } as const;
  readonly settings = {
    monitor: {
      name: "Git Deviation Monitoring",
      description: "Check the Git working tree for changes outside the approved file operations during implementation.",
      initial: true,
    },
    interval: {
      name: "Git Check Interval",
      description: "Set the time in seconds between Git working tree checks when deviation monitoring is enabled.",
      initial: 60,
    },
  };
  private readonly monitor = new Monitor();
  readonly actions = {
    advance: new FinishImplementation(this.monitor),
    planning: new ReturnToPlanning(),
  };

  private readonly start = new TextPrompt(
    "Proceed with implementation according to the approved plan. Verify and record progress for each step, then report the results to the owner.",
  ).register({ key: "lightweight.implementation.start", name: "Implementation Start", group: "Implementation" });

  async enter(ctx: StepContext<Work>) {
    ctx.logging.task.log("Entering Implementation");
    if (!ctx.repeating) await ctx.controlled().send(this.start);
    ctx.free();
  }

  resume(ctx: StepContext<Work>) {
    ctx.logging.task.log("Resuming Implementation");
    ctx.free();
  }

  intervalMs(ctx: Context<Work>) {
    if (this.monitor.enabled(ctx)) return Number(ctx.settings.interval) * 1000;
  }

  workerTools(ctx: Context<Work>) {
    if (this.monitor.pending(ctx)) return ["read", "grep", "find", "ls", "codemode", "subagent"];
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
