import { normalize } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type Context, type ToolContext } from "../../../../api.ts";
import type { Questionnaire } from "./questionnaire.ts";

export const reviewChatGuidance = `You are the owner's foreground conversation partner. Foreman assigns the implementation review to an independent reviewer in a separate background conversation. You can chat with the owner while that work proceeds.
Use foreman_review_status for current-pass progress and foreman_review_read for the full recorded findings, including earlier reviewers' contributions. Check the latest data before answering. Distinguish pending work from completed targets and identify which reviewer raised each concern. The absence of an assignment or reviewer tools in this chat is intentional, not evidence that the review has stopped.
Discuss findings and investigate specific questions at the owner's request, read-only. Do not perform or restart the assigned review, submit findings, modify the implementation or interfere with the reviewer.`;

export const reviewGuidance = `Read the actual implementation against the approved proposal. Assess completeness, fidelity, scope and explicit preservation requirements, not general code quality. No edits, remediation, test runs, linting, builds or static analysis. Do not reconstruct Git history, reopen design justification or suggest unrelated improvements.
Investigate every assigned target on every run. Follow relevant execution paths beyond the supplied links. Consult the plan's instructions and expected verification outcomes, and the PRD and acceptance criteria where available. Plan steps are context, not separate review targets. Treat the scratchpad as non-authoritative. Passing tests, progress, notes and explanations do not establish fulfillment. An acknowledged deviation is not approval.

For the assigned target:
- File: Check all declared operations on this path, their changes and each claimed contribution against the actual implementation. Check the reverse too: identify changes that the approved scope does not authorize, including undeclared mechanisms, extra behavior, assumptions, unrelated edits and excessive implementation.
- Requirement: Does observable behavior fulfill the owner's request, including explicit constraints, even if the implementation follows the design exactly?
- Open Decision: Does the implementation honor the approved answer across applicable paths without reinterpreting it?
- Architectural Decision: Check the actual mechanism, operation, effects and each contribution, including support for other decisions. Examine how the parts work together.
- Overall scope: Look beyond declared records for undeclared files, unauthorized cross-cutting behavior and scope expansion, including additions distributed across otherwise legitimate changes.

Unauthorized additions are discrepancies even when functional. Look for unapproved validation, restrictions, defaults, fallbacks, side effects, cleanup and defensive infrastructure.
Explicitly call foreman_review_finish for each assigned target with its supplied kind and id. If nothing is wrong, these alone suffice. Otherwise include flags only for concrete discrepancies. Give each a short category and a reason identifying the mismatch and where you observed it. Do not invent concerns, report successful checks or split one problem into multiple flags for different aspects of the same target. Recheck your own previous flags and include all that still apply: finishing replaces your findings for this target, not another reviewer's.`;

const titles = {
  file: "Files",
  requirement: "Requirements",
  open_decision: "Open Decisions",
  architectural_decision: "Architectural Decisions",
  overall_scope: "Overall Scope Compliance",
};
const kinds = Object.keys(titles) as (keyof typeof titles)[];
const strategies = { free: "Free Review", sequential: "Sequential Review", targeted: "Targeted Review" };
type Strategy = keyof typeof strategies;
const empty = Type.Object({});
const strict = { additionalProperties: false };
const flags = Type.Array(Type.Object({
  category: Type.String({ pattern: "\\S" }),
  reason: Type.String({ pattern: "\\S", maxLength: 500 }),
}, strict));
const finish = Type.Object({
  kind: Type.Enum(kinds), id: Type.String({ pattern: "\\S" }), flags: Type.Optional(flags),
}, strict);
type Submission = Static<typeof finish>;
export type Target = Pick<Submission, "kind" | "id">;
interface Contribution { occurrence: string; strategy: string; flags: Static<typeof flags> }
interface ReviewItem extends Target { contributions: Contribution[] }
interface Report { items: ReviewItem[]; pending: Target[] }

export class ReviewReport extends Artifact {
  readonly label = "Review Report";
  readonly description = "Shows completed implementation reviews and discrepancies flagged by each reviewer.";
  private data!: Report;
  strategy!: Strategy;

  static override tools() {
    return { read: new ReadReview(), status: new ReadReviewStatus(), finish: new FinishReviewTarget() };
  }

  get pending() { return this.data.pending; }
  hasFindings() { return this.data.items.some(item => item.contributions.length > 0); }
  complete() { return this.data.items.length > 0 && this.pending.length === 0; }

  async read() {
    const [report] = await this.query<[Report | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
    this.data = report ?? { items: [], pending: [] };
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  private async persist() {
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body: this.data });
  }

  private same(a: Target, b: Target) { return a.id === b.id && a.kind === b.kind; }
  isCurrent(target: Target) { return !!this.pending.length && this.same(target, this.pending[0]); }

  async begin() {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    const { files, decisions, openDecisions, requirements } = questionnaire.book;
    const subjects: Record<Target["kind"], string[]> = {
      file: Array.from(new Set(files.map(f => normalize(f.path)))),
      requirement: requirements.map(r => r.id),
      open_decision: openDecisions.map(q => q.id),
      architectural_decision: decisions.map(d => d.id),
      overall_scope: ["overall"],
    };
    this.data.pending = kinds.flatMap(kind => subjects[kind].map(id => ({ kind, id })));
    this.data.items = this.pending.map(target => ({
      ...target, contributions: this.data.items.find(item => this.same(item, target))?.contributions ?? [],
    }));
    await this.persist();
  }

  previous(occurrence: string, target?: Target) {
    return this.data.items.flatMap(item => {
      const own = item.contributions.find(c => c.occurrence === occurrence);
      if (!own || (target && !this.same(item, target))) return [];
      return [{ id: item.id, kind: item.kind, flags: own.flags }];
    });
  }

  async finish(occurrence: string, { kind, id, flags = [] }: Submission) {
    const target = { kind, id };
    const item = this.data.items.find(candidate => this.same(candidate, target));
    if (!item) throw new Error("Unknown " + kind + " target: " + id);
    if (this.strategy !== "free" && !this.isCurrent(target)) {
      throw new Error("Current item: " + JSON.stringify(this.pending[0], null, 2));
    }

    const prior = item.contributions.find(c => c.occurrence === occurrence);
    if (prior) prior.flags = flags;
    else item.contributions.push({ occurrence, strategy: strategies[this.strategy], flags });
    this.data.pending = this.pending.filter(t => !this.same(t, target));
    await this.persist();
    if (!this.pending.length) return "All targets reviewed";
    if (this.strategy === "targeted") return "Review recorded";
    return JSON.stringify(this.strategy === "free" ? this.pending : this.pending[0], null, 2);
  }

  get content() { return this.hasFindings() ? this.data : undefined; }

  details() { return JSON.stringify(this.data, null, 2); }

  progress(occurrence: string) {
    const total = this.data.items.length;
    const remaining = this.pending.length;
    let flags = 0;
    for (const item of this.data.items) {
      const own = item.contributions.find(c => c.occurrence === occurrence);
      // A repeated pass retains prior findings until each target is reviewed again.
      if (own?.flags.length && !this.pending.some(t => this.same(t, item))) flags += own.flags.length;
    }
    const current = this.strategy === "free" ? undefined : this.pending[0];
    return { strategy: strategies[this.strategy], completed: total - remaining, total, remaining, flags, current };
  }

  progressLabel(occurrence: string) {
    const { current, completed, total, flags } = this.progress(occurrence);
    const target = current ? `Reviewing: ${titles[current.kind]} — ${current.id}\n` : "";
    return target + `Progress: ${completed}/${total} · ${Math.floor(100 * completed / total)}% · ${flags} ${flags === 1 ? "flag" : "flags"}`;
  }

  summary() {
    const lines = ["Inspect the Review Report in Task View or discuss the findings here."];
    if (!this.hasFindings()) return lines.concat("No reviews recorded.").join("\n");
    if (this.pending.length) lines.push("Pending targets: " + this.pending.length);
    const flagged = this.data.items.filter(item => item.contributions.some(c => c.flags.length));
    if (!flagged.length) lines.push("No discrepancies flagged.");
    for (const item of flagged) {
      const categories = item.contributions.flatMap(c => c.flags.map(f => f.category));
      lines.push(titles[item.kind] + " · " + item.id + ": " + categories.join(", "));
    }
    return lines.join("\n");
  }

  render(theme: Theme) {
    const body = new Container();
    const line = (text: string, indent = 0) => body.addChild(new Text(text, indent, 0));
    if (this.pending.length) line(theme.fg("warning", "Pending targets: " + this.pending.length));
    for (const kind of kinds) {
      const items = this.data.items.filter(item => item.kind === kind);
      if (!items.length) continue;
      line(theme.fg("accent", theme.bold("━━  " + titles[kind])));
      for (const item of items) {
        const pending = this.pending.some(t => this.same(t, item));
        line(theme.bold(item.id) + (pending ? theme.fg("warning", " · Pending") : ""), 2);
        for (const { strategy, occurrence, flags } of item.contributions) {
          const label = strategy + theme.fg("muted", " · " + occurrence.slice(0, 8));
          line(label + (flags.length ? "" : theme.fg("success", " · No flags")), 4);
          for (const flag of flags) line(theme.fg("warning", flag.category) + ": " + flag.reason, 6);
        }
      }
    }
    return body;
  }
}

class ReadReview extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new TextPrompt("Read review targets, pending work and each reviewer's flags.").register("lightweight.review.read");

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.details();
  }
}

class ReadReviewStatus extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new TextPrompt(
    "Read the current review pass's strategy, progress and flag count. Only ordered reviews assign a current target.",
  ).register("lightweight.review.status");

  override available(ctx: Context) {
    return Object.keys(strategies).some(strategy => ctx.step?.endsWith("/" + strategy + "-review"));
  }

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return JSON.stringify(report.progress(ctx.task.position[1]), null, 2);
  }
}

class FinishReviewTarget extends ArtifactTool<typeof finish> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = finish;
  readonly description = new TextPrompt(
    "Finish one reviewed target with its assigned kind and id. Supply all current discrepancies as flags with a short category and concrete reason. This replaces only your previous flags for this target. Omit flags or send [] when none remain.",
  ).register("lightweight.review.finish");

  run(ctx: ToolContext, input: Submission) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.finish(ctx.task.position[1], input);
  }
}
