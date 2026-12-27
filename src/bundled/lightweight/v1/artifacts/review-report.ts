import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type Context, type ToolContext } from "../../../../api.ts";
import type { Questionnaire } from "./questionnaire.ts";

const strategies = { free: "Free Review", sequential: "Sequential Review", targeted: "Targeted Review" };
type Strategy = keyof typeof strategies;
const empty = Type.Object({});
const strict = { additionalProperties: false };
const flags = Type.Array(Type.Object({
  category: Type.Enum(["FULFILLMENT", "SCOPE_EXPANSION", "UNDECLARED_ARCHITECTURE"] as const),
  reason: Type.String({ pattern: "\\S", maxLength: 500 }),
}, strict));
const finish = Type.Object({
  id: Type.String({ pattern: "^D[0-9]{3,}$" }), flags: Type.Optional(flags),
}, strict);
type Submission = Static<typeof finish>;
interface Contribution { occurrence: string; strategy: string; flags: Static<typeof flags> }
interface ReviewItem { id: string; contributions: Contribution[] }
interface Report { items: ReviewItem[]; pending: string[] }

export class ReviewReport extends Artifact {
  readonly label = "Review Report";
  readonly description = "Shows each reviewer's findings for the approved Architectural Decisions.";
  private data!: Report;
  strategy!: Strategy;

  static override tools() {
    return { read: new ReadReview(), status: new ReadReviewStatus(), finish: new FinishReviewDecision() };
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

  async begin() {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    const previous = new Map(this.data.items.map(item => [item.id, item]));
    this.data.pending = questionnaire.book.decisions.map(d => d.id);
    this.data.items = this.pending.map(id => previous.get(id) ?? { id, contributions: [] });
    await this.persist();
  }

  previous(occurrence: string, decisionId?: string) {
    return this.data.items.flatMap(item => {
      if (decisionId && item.id !== decisionId) return [];
      const own = item.contributions.find(c => c.occurrence === occurrence);
      return own ? [{ id: item.id, flags: own.flags }] : [];
    });
  }

  async finish(occurrence: string, { id, flags = [] }: Submission) {
    const item = this.data.items.find(candidate => candidate.id === id);
    if (!item) throw new Error("Unknown Architectural Decision: " + id);
    if (this.strategy !== "free" && this.pending[0] !== id) {
      throw new Error("Current decision: " + this.pending[0]);
    }

    const prior = item.contributions.find(c => c.occurrence === occurrence);
    if (prior) prior.flags = flags;
    else item.contributions.push({ occurrence, strategy: strategies[this.strategy], flags });
    this.data.pending = this.pending.filter(pending => pending !== id);
    await this.persist();
    if (!this.pending.length) return "All decisions reviewed";
    if (this.strategy === "sequential") return "Next decision: " + this.pending[0];
    if (this.strategy === "free") return "Review recorded. Decisions remaining: " + this.pending.length;
    return "Review recorded";
  }

  get content() { return this.hasFindings() ? this.data : undefined; }

  details() { return JSON.stringify(this.data, null, 2); }

  progress(occurrence: string) {
    const total = this.data.items.length;
    const remaining = this.pending.length;
    let flags = 0;
    for (const item of this.data.items) {
      const own = item.contributions.find(c => c.occurrence === occurrence);
      // A repeated pass retains prior findings until each decision is reviewed again.
      if (own?.flags.length && !this.pending.includes(item.id)) flags += own.flags.length;
    }
    const current = this.strategy === "free" ? undefined : this.pending[0];
    return { strategy: strategies[this.strategy], completed: total - remaining, total, remaining, flags, current };
  }

  progressLabel(occurrence: string) {
    const { current, completed, total, flags } = this.progress(occurrence);
    const decision = current ? `Reviewing: Architectural Decision — ${current}\n` : "";
    return decision + `Progress: ${completed}/${total} · ${Math.floor(100 * completed / total)}% · ${flags} ${flags === 1 ? "flag" : "flags"}`;
  }

  render(theme: Theme) {
    const body = new Container();
    const line = (text: string, indent = 0) => body.addChild(new Text(text, indent, 0));
    if (this.pending.length) line(theme.fg("warning", "Pending decisions: " + this.pending.length));
    line(theme.fg("accent", theme.bold("━━  Architectural Decisions")));
    for (const { id, contributions } of this.data.items) {
      line(theme.bold(id) + (this.pending.includes(id) ? theme.fg("warning", " · Pending") : ""), 2);
      for (const { strategy, occurrence, flags } of contributions) {
        const label = strategy + theme.fg("muted", " · " + occurrence.slice(0, 8));
        line(label + (flags.length ? "" : theme.fg("success", " · No flags")), 4);
        for (const flag of flags) line(theme.fg("warning", flag.category) + ": " + flag.reason, 6);
      }
    }
    return body;
  }
}

class ReadReview extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new TextPrompt("Read Architectural Decisions under review, pending decision IDs and each reviewer's flags.").register({ key: "lightweight.review.read", name: "Read Review Report", group: "Review Report Tools" });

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
    "Read the current review pass's strategy, progress and flag count. Only ordered reviews identify a current decision.",
  ).register({ key: "lightweight.review.status", name: "Read Review Status", group: "Review Report Tools" });

  override available(ctx: Context) {
    return Object.keys(strategies).some(strategy => ctx.step?.endsWith("/" + strategy + "-review"));
  }

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return JSON.stringify(report.progress(ctx.task.position[1]), null, 2);
  }
}

class FinishReviewDecision extends ArtifactTool<typeof finish> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = finish;
  readonly description = new TextPrompt(
    "Finish one Architectural Decision by id. Supply all current discrepancies as flags with a category and concrete reason. This replaces only your previous flags for this decision. Omit flags or send [] when none remain.",
  ).register({ key: "lightweight.review.finish", name: "Finish Decision Review", group: "Review Report Tools" });

  run(ctx: ToolContext, input: Submission) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.finish(ctx.task.position[1], input);
  }
}
