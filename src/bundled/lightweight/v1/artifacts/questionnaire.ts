import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, resolve, win32 } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type Context, type ToolContext } from "../../../../api.ts";
import type { ImplementationPlan } from "./plan.ts";

const strict = { additionalProperties: false };
const text = Type.String({ pattern: "\\S" });
const requirement_id = Type.String({ pattern: "^R[0-9]{3,}$" });
const open_decision_id = Type.String({ pattern: "^O[0-9]{3,}$" });
const decision_id = Type.String({ pattern: "^D[0-9]{3,}$" });
const file_id = Type.String({ pattern: "^F[0-9]{3,}$" });
const contribution_id = Type.String({ pattern: "^C[0-9]{3,}$" });
const excerpt = Type.String({ pattern: "\\S", maxLength: 500 });
const source = Type.Union([
  Type.Object({ quote: excerpt, model_quote: Type.Optional(excerpt) }, strict),
  Type.Object({ document: Type.String({ pattern: "^\\S(?:[^\\r\\n]*\\S)?$", maxLength: 500 }), passage: excerpt }, strict),
  Type.Object({ question: excerpt, selection: excerpt }, strict),
]);
const requirement = { statement: Type.String({ pattern: "\\S", maxLength: 250 }), source };
const question = {
  requirement_id,
  question: Type.String({ pattern: "\\S", maxLength: 200 }),
  ambiguity: Type.String({ pattern: "\\S", maxLength: 300 }),
};
const mechanism = {
  mechanism: Type.String({ pattern: "\\S", maxLength: 300 }),
  operation: Type.String({ pattern: "\\S", maxLength: 750 }),
  effects: Type.String({ pattern: "\\S", maxLength: 500 }),
};
const operation = {
  path: text, operation: Type.Enum(["create", "modify", "delete", "rename"] as const),
  destination: Type.Optional(text), change: Type.String({ pattern: "\\S", maxLength: 1000 }),
};
const contribution = Type.String({ pattern: "\\S", maxLength: 400 });
const origin = Type.Union([
  Type.Object({ requirement_id, contribution }, strict),
  Type.Object({ open_decision_id, contribution }, strict),
  Type.Object({ decision_id, contribution }, strict),
]);
const implementation = Type.Object({ decision_id, contribution: Type.String({ pattern: "\\S", maxLength: 500 }) }, strict);
const nullable = Type.Union([Type.Null(), Type.String({ pattern: "\\S", maxLength: 750 })]);
const brief = Type.Union([Type.Null(), Type.String({ pattern: "\\S", maxLength: 500 })]);
const evaluation = Type.Object({ assessment: Type.String({ pattern: "\\S", maxLength: 750 }) }, strict);
const investigation = Type.String({ pattern: "\\S", maxLength: 750 });

const architectural = Type.Object({
  necessity: Type.Object({ omission_consequence: Type.String({ pattern: "\\S", maxLength: 750 }) }, strict),
  existing_capabilities: Type.Object({ investigation, available: nullable, limitation: nullable }, strict),
  simpler_alternative: Type.Object({ investigation, alternative: brief, assessment: nullable }, strict),
  scope_compliance: Type.Object({ additional_behavior: brief, assumptions: brief }, strict),
  implementation_coverage: evaluation, undeclared_mechanisms: evaluation, attention_required: nullable,
}, strict);
const placement = Type.Object({
  placement: evaluation,
  proportionality: Type.Object({ investigation, excess: nullable, simpler_alternative: nullable }, strict),
  scope_compliance: Type.Object({ additional_changes: nullable }, strict),
  existing_functionality: Type.Object({
    investigation, affected_consumers: nullable, behavior_to_preserve: nullable, potential_regressions: nullable,
  }, strict),
  attention_required: nullable,
}, strict);
const single = { additionalProperties: false, minProperties: 1, maxProperties: 1 };
const affected = Type.Object({ decision_id, requirement_id }, strict);
const questionKey = Type.Object({ open_decision_id }, strict);

const submissions = {
  read: Type.Object({}),
  create_requirement: Type.Object(requirement, strict),
  update_requirement: Type.Object({ requirement_id, ...requirement }, strict),
  remove_requirement: Type.Object({ requirement_id }, strict),
  create_open_decision: Type.Object(question, strict),
  update_open_decision: Type.Object({ open_decision_id, ...question }, strict),
  remove_open_decision: questionKey,
  reaffirm_open_decision: Type.Object({ open_decision_id, reason: Type.String({ pattern: "\\S", maxLength: 300 }) }, strict),
  record_owner_answer: Type.Object({ open_decision_id, answer: Type.String({ pattern: "\\S", maxLength: 250 }), source }, strict),
  propose_resolution: Type.Object({ open_decision_id, decision_id }, strict),
  request_consultation: questionKey,
  reopen_open_decision: questionKey,
  create_architectural_decision: Type.Object(mechanism, strict),
  update_architectural_decision: Type.Object({ decision_id, ...mechanism }, strict),
  remove_architectural_decision: Type.Object({ decision_id }, strict),
  create_file_operation: Type.Object(operation, strict),
  update_file_operation: Type.Object({ file_id, ...operation }, strict),
  remove_file_operation: Type.Object({ file_id }, strict),
  add_decision_contribution: Type.Object({ decision_id, link: origin }, strict),
  update_decision_contribution: Type.Object({ decision_id, contribution_id, link: origin }, strict),
  remove_decision_contribution: Type.Object({ decision_id, contribution_id }, strict),
  add_file_contribution: Type.Object({ file_id, link: implementation }, strict),
  update_file_contribution: Type.Object({ file_id, contribution_id, link: implementation }, strict),
  remove_file_contribution: Type.Object({ file_id, contribution_id }, strict),
  set_approval: Type.Object({
    id: Type.Union([requirement_id, open_decision_id, decision_id, file_id]),
    approval: Type.Enum(["PENDING", "APPROVED", "REEXAMINATION_REQUIRED"] as const),
  }, strict),
  set_decision_finding: Type.Object({ decision_id, finding: Type.Partial(architectural, single) }, strict),
  add_affected_requirement: affected,
  remove_affected_requirement: affected,
  finish_decision: Type.Object({ decision_id }, strict),
  set_file_finding: Type.Object({ file_id, finding: Type.Partial(placement, single) }, strict),
  assess_file_contribution: Type.Object({
    file_id, contribution_id, assessment: Type.String({ pattern: "\\S", maxLength: 750 }), discrepancies: nullable,
  }, strict),
  finish_file: Type.Object({ file_id }, strict),
};
type Submission<K extends keyof typeof submissions> = Static<(typeof submissions)[K]>;

interface View { theme: Theme; body: Container }
type Approved = Submission<"set_approval">;
type Intent = Submission<"create_requirement">;
type Query = Submission<"create_open_decision">;
type Mechanism = Submission<"create_architectural_decision">;
type FileEdit = Submission<"create_file_operation">;
type Basis = Submission<"add_decision_contribution">["link"];
type Claim = Submission<"add_file_contribution">["link"];
type Finding = Omit<Submission<"assess_file_contribution">, "file_id" | "contribution_id">;
type ArchitecturalExam = Submission<"set_decision_finding">["finding"];
type FileExam = Submission<"set_file_finding">["finding"];
type DecisionExam = Omit<ArchitecturalExam, "necessity"> & {
  necessity?: { affected_requirements: string[]; omission_consequence?: string };
};
interface Examination<T> extends Approved {
  status: "PENDING" | "EXAMINED" | "ATTENTION_REQUIRED" | "REEXAMINATION_REQUIRED";
  examination?: T;
}
interface Resolution {
  status: "OPEN" | "PROPOSED" | "RESOLVED_BY_OWNER" | "CONSULTATION_REQUIRED" | "RESOLVED_BY_MODEL";
  decision?: string;
  answer?: string;
  source?: Intent["source"];
}
export type Requirement = Intent & Approved;
export type Question = Query & Approved & Resolution & { reaffirmation?: string; needsReview?: boolean };
export type Decision = Mechanism & Examination<DecisionExam> & { links: (Basis & { id: string })[] };
export type Declaration = FileEdit & Examination<FileExam> & {
  links: (Claim & { id: string; finding?: Finding & { id: string } })[];
};
type Proposal = Decision | Declaration;
export interface Book {
  requirements: Requirement[];
  openDecisions: Question[];
  decisions: Decision[];
  files: Declaration[];
}
interface Ledger {
  book: Book;
  sequence: Record<"requirement" | "openDecision" | "decision" | "file" | "contribution" | "assessment", number>;
}

export class Questionnaire extends Artifact {
  readonly label = "Questionnaire";
  readonly description = "Requirements, open questions, architectural decisions and proposed file operations with their justifications.";
  private ledger!: Ledger;
  private readonly affectedIds = new Set<string>();

  static override tools() {
    return {
      read: new Read(),
      create_requirement: new CreateRequirement(),
      update_requirement: new UpdateRequirement(),
      remove_requirement: new RemoveRequirement(),
      create_open_decision: new CreateOpenDecision(),
      update_open_decision: new UpdateOpenDecision(),
      remove_open_decision: new RemoveOpenDecision(),
      reaffirm_open_decision: new ReaffirmOpenDecision(),
      record_owner_answer: new RecordOwnerAnswer(),
      propose_resolution: new ProposeResolution(),
      request_consultation: new RequestConsultation(),
      reopen_open_decision: new ReopenOpenDecision(),
      create_architectural_decision: new CreateArchitecturalDecision(),
      update_architectural_decision: new UpdateArchitecturalDecision(),
      remove_architectural_decision: new RemoveArchitecturalDecision(),
      create_file_operation: new CreateFileOperation(),
      update_file_operation: new UpdateFileOperation(),
      remove_file_operation: new RemoveFileOperation(),
      add_decision_contribution: new AddDecisionContribution(),
      update_decision_contribution: new UpdateDecisionContribution(),
      remove_decision_contribution: new RemoveDecisionContribution(),
      add_file_contribution: new AddFileContribution(),
      update_file_contribution: new UpdateFileContribution(),
      remove_file_contribution: new RemoveFileContribution(),
      set_approval: new SetApproval(),
      set_decision_finding: new SetDecisionFinding(),
      add_affected_requirement: new AddAffectedRequirement(),
      remove_affected_requirement: new RemoveAffectedRequirement(),
      finish_decision: new FinishDecision(),
      set_file_finding: new SetFileFinding(),
      assess_file_contribution: new AssessFileContribution(),
      finish_file: new FinishFile(),
    };
  }

  get book() { return this.ledger.book; }
  get content() { return Object.values(this.book).some(list => list.length) ? this.book : undefined; }
  summary() { return JSON.stringify({ questionnaire: this.book }, null, 2); }

  async read() {
    const [ledger] = await this.query<[Ledger | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
    this.ledger = ledger ?? {
      sequence: { requirement: 0, openDecision: 0, decision: 0, file: 0, contribution: 0, assessment: 0 },
      book: { requirements: [], openDecisions: [], decisions: [], files: [] },
    };
    this.affectedIds.clear();
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  private async commit(result: string) {
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body: this.ledger });
    if (this.affectedIds.size) {
      const plan: ImplementationPlan | undefined = this.artifacts.find("plan");
      await plan?.invalidate(this.affectedIds);
      this.affectedIds.clear();
    }
    return result;
  }

  private next(kind: keyof Ledger["sequence"]) {
    const prefix = { requirement: "R", openDecision: "O", decision: "D", file: "F", contribution: "C", assessment: "A" };
    return prefix[kind] + String(++this.ledger.sequence[kind]).padStart(3, "0");
  }

  private require<T extends { id: string }>(records: T[], id: string) {
    const item = records.find(entry => entry.id === id);
    if (!item) throw new Error("Unknown record: " + id);
    return item;
  }

  target(link: Basis) {
    if ("decision_id" in link) return link.decision_id;
    return "open_decision_id" in link ? link.open_decision_id : link.requirement_id;
  }

  // Follow each contribution from the supporting mechanism toward the design it serves.
  upstream(decisions: Decision[]) {
    const byId = new Map(this.book.decisions.map(d => [d.id, d]));
    const reached = new Set(decisions);
    for (const d of reached) {
      for (const link of d.links) {
        if ("decision_id" in link) {
          const target = byId.get(link.decision_id);
          if (target) reached.add(target);
        }
      }
    }
    return [...reached];
  }

  origins(decisions: Decision[]) {
    const upstream = this.upstream(decisions);
    const ids = new Set(upstream.flatMap(d => d.links.map(link => this.target(link))));
    const openDecisions = this.book.openDecisions.filter(q => ids.has(q.id));
    openDecisions.forEach(q => ids.add(q.requirement_id));
    const requirements = this.book.requirements.filter(r => ids.has(r.id));
    const supported = upstream.filter(d => !decisions.includes(d));
    return supported.length ? { requirements, openDecisions, supported: supported.map(d => this.declaration(d)) }
      : { requirements, openDecisions };
  }

  decisionsFor(files: Pick<Declaration, "links">[]) {
    const ids = new Set(files.flatMap(f => f.links.map(l => l.decision_id)));
    return this.book.decisions.filter(d => ids.has(d.id));
  }

  filesFor(decisions: Decision[]) {
    const ids = new Set(decisions.map(d => d.id));
    return this.book.files.filter(f => f.links.some(l => ids.has(l.decision_id)));
  }

  // Walk the same links in reverse. Only decisions reachable from an origin are grounded.
  private dependencies(ids: Set<string>) {
    const incoming = new Map<string, Decision[]>();
    for (const d of this.book.decisions) {
      for (const link of d.links) {
        const id = this.target(link);
        const entries = incoming.get(id);
        if (entries) entries.push(d);
        else incoming.set(id, [d]);
      }
    }
    const targets = new Set(ids);
    const reached = new Set<Decision>();
    for (const id of targets) {
      for (const d of incoming.get(id) ?? []) {
        reached.add(d);
        targets.add(d.id);
      }
    }
    return [...reached];
  }

  private declaration(item: Proposal) {
    const { approval, status, examination, ...declaration } = item;
    return declaration;
  }

  decisionEvidence(decision: Decision) {
    const files = this.filesFor([decision]);
    return {
      item: this.declaration(decision), ...this.origins([decision]),
      files: files.map(f => this.declaration(f)),
      shared: this.decisionsFor(files).filter(d => d.id !== decision.id).map(d => this.declaration(d)),
    };
  }

  fileEvidence(file: Declaration) {
    const decisions = this.decisionsFor([file]);
    return { item: this.declaration(file), decisions, ...this.origins(decisions) };
  }

  private approvalIssues(items: Approved[]) {
    return items.filter(r => r.approval !== "APPROVED").map(r => r.id + ": approval " + r.approval);
  }

  requirementIssues() { return this.book.requirements.length ? [] : ["Record the owner's requirements"]; }

  scopeIssues() {
    const issues = this.requirementIssues();
    const known = new Set(this.book.requirements.map(r => r.id));
    for (const q of this.book.openDecisions) {
      if (!known.has(q.requirement_id)) issues.push(`${q.id}: missing requirement ${q.requirement_id}. Remove or correct this open decision.`);
      else if (q.needsReview) issues.push(`${q.id}: amend, remove or reaffirm after changing ${q.requirement_id}.`);
    }
    return issues;
  }

  reviewIssues() {
    return this.scopeIssues().concat(this.approvalIssues([...this.book.requirements, ...this.book.openDecisions]));
  }

  private missingContributions(rows: Proposal[]) {
    return rows.filter(r => !r.links.length).map(r => r.id + ": add at least one contribution");
  }

  private groundedDecisions() {
    const { requirements, openDecisions } = this.book;
    return new Set(this.dependencies(new Set([...requirements, ...openDecisions].map(r => r.id))));
  }

  architectureIssues() {
    const { decisions, requirements, openDecisions } = this.book;
    const grounded = this.groundedDecisions();
    const valid = new Set([...requirements, ...openDecisions, ...decisions].map(r => r.id));
    const covered = new Set<string>();
    const issues: string[] = [];
    for (const d of decisions) {
      if (d.links.length && !grounded.has(d)) issues.push(d.id + ": no path to a requirement or Open Decision");
      for (const link of d.links) {
        const id = this.target(link);
        if (!valid.has(id)) issues.push(`${d.id}: missing link target ${id}. Update or remove the decision.`);
        covered.add(id);
      }
    }
    issues.push(...this.missingContributions(decisions));
    for (const q of openDecisions) if (covered.has(q.id)) covered.add(q.requirement_id);
    for (const item of [...openDecisions, ...requirements]) {
      if (!covered.has(item.id)) issues.push(item.id + ": no linked architectural decision");
    }
    return issues;
  }

  fileIssues() {
    const { decisions, files } = this.book;
    const uncovered = new Set(decisions.map(d => d.id));
    const issues: string[] = [];
    for (const file of files) {
      for (const { decision_id } of file.links) {
        if (!decisions.some(d => d.id === decision_id)) issues.push(`${file.id}: missing decision ${decision_id}. Update or remove the file operation.`);
        uncovered.delete(decision_id);
      }
    }
    return [...issues, ...this.missingContributions(files), ...Array.from(uncovered, id => id + ": no linked file operation")];
  }

  complete() { return this.deficiencies().length === 0; }

  deficiencies() {
    const issues = this.reviewIssues().concat(this.architectureIssues(), this.fileIssues());
    for (const q of this.book.openDecisions) {
      if (!q.status.startsWith("RESOLVED_BY_")) issues.push(q.id + ": " + q.status);
    }
    for (const item of [...this.book.decisions, ...this.book.files]) {
      if (item.status !== "EXAMINED") issues.push(item.id + ": " + item.status);
      issues.push(...this.approvalIssues([item]));
    }
    return issues;
  }

  private words(value: string) { return value.trim().replace(/\s+/g, " "); }

  private async verify(ctx: Context, source: Intent["source"]) {
    if ("selection" in source) return;
    if ("document" in source) {
      if (!isAbsolute(source.document)) throw new Error("Provide an absolute document path, without section or line numbers.");
      const body = await readFile(source.document, "utf8");
      if (!this.words(body).includes(this.words(source.passage))) {
        throw new Error("Passage not found in " + source.document + ". Cite the exact text of the document.");
      }
      return;
    }
    if (source.model_quote !== undefined && !ctx.hasAssistantQuote(source.model_quote)) {
      throw new Error("Model quote not found in an assistant message on the current session branch. Cite the model's exact words.");
    }
    const exact = this.words(source.quote);
    for (const message of ctx.userMessages()) if (this.words(message).includes(exact)) return;
    throw new Error("Quote not found in a user message on the current session branch. Cite the owner's exact words.");
  }

  private reconsider(item: Approved) {
    if (item.approval !== "PENDING") item.approval = "REEXAMINATION_REQUIRED";
  }

  private revisit(item: Proposal) {
    this.reconsider(item);
    if (item.status !== "PENDING") item.status = "REEXAMINATION_REQUIRED";
  }

  // A file change reopens its linked decisions for examination, not every file those decisions touch.
  private fileChanged(file: Declaration, before: Decision[] = []) {
    const linked = this.decisionsFor([file]);
    for (const decision of new Set([...before, ...linked])) this.revisit(decision);
    this.revisit(file);
    this.affectedIds.add(file.id);
  }

  private mechanismChanged(decision: Decision) {
    this.decisionChanged(decision, true);
    for (const support of this.dependencies(new Set([decision.id]))) {
      if (support !== decision) this.decisionChanged(support);
    }
  }

  private decisionChanged(decision: Decision, mechanism = false) {
    this.revisit(decision);
    this.affectedIds.add(decision.id);
    for (const question of this.book.openDecisions) {
      if (question.decision !== decision.id) continue;
      const connected = decision.links.some(link => this.target(link) === question.id);
      if (!connected || question.status === "RESOLVED_BY_MODEL") this.resolve(question, { status: "OPEN" });
    }
    const files = this.filesFor([decision]);
    for (const file of files) {
      this.revisit(file);
      this.affectedIds.add(file.id);
    }
    if (mechanism) this.decisionsFor(files).forEach(shared => this.revisit(shared));
  }

  async requirement(ctx: Context, request: Intent, id?: string) {
    await this.verify(ctx, request.source);
    const { requirements, openDecisions } = this.book;
    if (!id) {
      const assigned = this.next("requirement");
      requirements.push({ ...request, id: assigned, approval: "PENDING" });
      return this.commit(assigned);
    }
    const item = this.require(requirements, id);
    if (request.statement === item.statement && equal(item.source, request.source)) return id;
    Object.assign(item, request);
    this.reconsider(item);
    const affected = new Set([id]);
    this.affectedIds.add(id);
    for (const question of openDecisions.filter(q => q.requirement_id === id)) {
      affected.add(question.id);
      question.needsReview = true;
      delete question.reaffirmation;
      this.reconsider(question);
    }
    for (const d of this.dependencies(affected)) this.decisionChanged(d);
    return this.commit(id);
  }

  withdrawRequirement(id: string) {
    const { requirements, openDecisions } = this.book;
    this.require(requirements, id);
    this.book.requirements = requirements.filter(r => r.id !== id);
    this.affectedIds.add(id);
    this.prune(new Set([id, ...openDecisions.filter(q => q.requirement_id === id).map(q => q.id)]));
    return this.commit(id);
  }

  async question(input: Query, id?: string) {
    this.require(this.book.requirements, input.requirement_id);
    const items = this.book.openDecisions;
    if (!id) {
      const assigned = this.next("openDecision");
      items.push({ id: assigned, ...input, status: "OPEN", approval: "PENDING" });
      return this.commit(assigned);
    }
    const item = this.require(items, id);
    const { question, ambiguity, requirement_id } = item;
    if (equal({ question, ambiguity, requirement_id }, input)) {
      if (item.needsReview) throw new Error("Unchanged open decision. Reaffirm it with a reason instead.");
      return id;
    }
    for (const d of this.dependencies(new Set([id]))) this.decisionChanged(d);
    this.reconsider(item);
    items[items.indexOf(item)] = { ...input, id, status: "OPEN", approval: item.approval };
    return this.commit(id);
  }

  private prune(ids: Set<string>) {
    this.book.openDecisions = this.book.openDecisions.filter(q => !ids.has(q.id));
    const affected = this.dependencies(ids);
    const grounded = this.groundedDecisions();
    for (const d of affected) {
      if (grounded.has(d)) continue;
      ids.add(d.id);
      this.dropDecision(d);
    }
    for (const d of affected) {
      if (ids.has(d.id)) continue;
      const before = d.links.length;
      d.links = d.links.filter(link => !ids.has(this.target(link)));
      this.decisionChanged(d, before !== d.links.length);
      const necessity = d.examination?.necessity;
      if (!necessity) continue;
      const valid = this.origins([d]).requirements.map(r => r.id);
      necessity.affected_requirements = necessity.affected_requirements.filter(id => valid.includes(id));
    }
  }

  withdrawQuestion(id: string) {
    this.require(this.book.openDecisions, id);
    this.prune(new Set([id]));
    return this.commit(id);
  }

  reaffirm(id: string, reason: string) {
    const q = this.require(this.book.openDecisions, id);
    this.require(this.book.requirements, q.requirement_id);
    if (!q.needsReview) throw new Error(id + ": no reassessment due");
    delete q.needsReview;
    q.reaffirmation = reason;
    this.reconsider(q);
    return this.commit(id);
  }

  private resolve(question: Question, resolution: Resolution) {
    this.require(this.book.requirements, question.requirement_id);
    const { status, answer, source, decision } = question;
    if (status === resolution.status && decision === resolution.decision && answer === resolution.answer &&
        equal(source, resolution.source)) return;
    const impacted = this.dependencies(new Set([question.id]));
    for (const item of [...impacted, ...this.filesFor(impacted)]) this.revisit(item);
    this.reconsider(question);
    delete question.source;
    delete question.answer;
    delete question.decision;
    Object.assign(question, resolution);
    this.affectedIds.add(question.id);
  }

  private changeAnswer(id: string, resolution: Resolution) {
    this.resolve(this.require(this.book.openDecisions, id), resolution);
    return this.commit(id);
  }

  async answer(ctx: Context, { open_decision_id, answer, source }: Submission<"record_owner_answer">) {
    await this.verify(ctx, source);
    return this.changeAnswer(open_decision_id, { answer, source, status: "RESOLVED_BY_OWNER" });
  }

  propose(id: string, decision: string) {
    const item = this.require(this.book.decisions, decision);
    if (!item.links.some(link => this.target(link) === id)) throw new Error(decision + " must be active and linked to " + id);
    return this.changeAnswer(id, { decision, status: item.status === "EXAMINED" ? "RESOLVED_BY_MODEL" : "PROPOSED" });
  }

  consult(id: string) { return this.changeAnswer(id, { status: "CONSULTATION_REQUIRED" }); }
  reopen(id: string) { return this.changeAnswer(id, { status: "OPEN" }); }

  async mechanism(input: Mechanism, id?: string) {
    const decisions = this.book.decisions;
    if (!id) {
      const assigned = this.next("decision");
      decisions.push({ ...input, id: assigned, approval: "PENDING", status: "PENDING", links: [] });
      return this.commit(assigned);
    }
    const current = this.require(decisions, id);
    const { mechanism, operation, effects } = current;
    if (equal(input, { mechanism, operation, effects })) return id;
    Object.assign(current, input);
    this.mechanismChanged(current);
    return this.commit(id);
  }

  async connectDecision(parent: string, link: Basis, id?: string) {
    const d = this.require(this.book.decisions, parent);
    if ("requirement_id" in link) this.require(this.book.requirements, link.requirement_id);
    else if ("open_decision_id" in link) this.require(this.book.openDecisions, link.open_decision_id);
    else {
      if (parent === link.decision_id) throw new Error(parent + ": a decision cannot support itself");
      this.require(this.book.decisions, link.decision_id);
    }
    const replacement = { ...link, id: id ?? this.next("contribution") };
    if (id) {
      const old = this.require(d.links, id);
      if (equal(old, replacement)) return id;
      d.links[d.links.indexOf(old)] = replacement;
    } else d.links.push(replacement);
    this.mechanismChanged(d);
    return this.commit(replacement.id);
  }

  unlinkDecision(parent: string, id: string) {
    const d = this.require(this.book.decisions, parent);
    this.require(d.links, id);
    d.links = d.links.filter(link => link.id !== id);
    this.mechanismChanged(d);
    return this.commit(id);
  }

  private dropDecision(d: Decision) {
    this.decisionChanged(d, true);
    for (const q of this.book.openDecisions) if (q.decision === d.id) this.resolve(q, { status: "OPEN" });
    this.book.decisions = this.book.decisions.filter(other => other !== d);
    for (const f of this.filesFor([d])) {
      f.links = f.links.filter(link => link.decision_id !== d.id);
      if (!f.links.length) this.book.files = this.book.files.filter(file => file !== f);
    }
  }

  withdrawDecision(id: string) {
    this.dropDecision(this.require(this.book.decisions, id));
    this.prune(new Set([id]));
    return this.commit(id);
  }

  checkRelativePath(name: string) {
    const parts = name.split(/[\\/]/);
    if (win32.parse(name).root || /[?*\n\r]/.test(name) || parts.includes("..") || !parts.at(-1) || parts.at(-1) === ".") {
      throw new Error("Expected one repository-relative file path without wildcards: " + name);
    }
  }

  private async validatePath(root: string, name: string, existing: boolean) {
    this.checkRelativePath(name);
    const stat = await lstat(resolve(root, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (existing && !stat) throw new Error("File does not exist: " + name);
    if (!existing && stat) throw new Error("Path already exists: " + name);
    if (stat && !(stat.isFile() || stat.isSymbolicLink())) throw new Error("Expected a file: " + name);
  }

  async operation(ctx: Context, input: FileEdit, id?: string) {
    const prior = id ? this.require(this.book.files, id) : undefined;
    const { path, operation, destination } = input;
    if (operation === "rename" && !destination) throw new Error("Missing destination for " + path);
    if (operation !== "rename" && destination !== undefined) throw new Error("Only rename accepts a destination.");
    const same = prior && prior.path === path && prior.operation === operation && prior.destination === destination;
    if (!(ctx.repeating && same)) {
      const root = ctx.tree ?? ctx.cwd;
      await this.validatePath(root, path, operation !== "create");
      if (destination) await this.validatePath(root, destination, false);
    }
    if (!prior) {
      const assigned = this.next("file");
      this.book.files.push({ ...input, id: assigned, links: [], status: "PENDING", approval: "PENDING" });
      return this.commit(assigned);
    }
    if (same && prior.change === input.change) return prior.id;
    delete prior.destination;
    Object.assign(prior, input);
    this.fileChanged(prior);
    return this.commit(prior.id);
  }

  async connectFile(parent: string, claim: Claim, id?: string) {
    const f = this.require(this.book.files, parent);
    this.require(this.book.decisions, claim.decision_id);
    const before = this.decisionsFor([f]);
    const key = id ?? this.next("contribution");
    if (id) {
      const old = this.require(f.links, id);
      if (old.contribution === claim.contribution && old.decision_id === claim.decision_id) return id;
      Object.assign(old, claim);
    } else f.links.push({ id: key, ...claim });
    this.fileChanged(f, before);
    return this.commit(key);
  }

  unlinkFile(parent: string, id: string) {
    const f = this.require(this.book.files, parent);
    this.require(f.links, id);
    const before = this.decisionsFor([f]);
    f.links = f.links.filter(link => link.id !== id);
    this.fileChanged(f, before);
    return this.commit(id);
  }

  withdrawFile(id: string) {
    const file = this.require(this.book.files, id);
    this.fileChanged(file);
    this.book.files = this.book.files.filter(f => f !== file);
    return this.commit(id);
  }

  private pending(item: Proposal) { return item.status === "PENDING" || item.status === "REEXAMINATION_REQUIRED"; }
  get nextDecision() { return this.book.decisions.find(d => this.pending(d)); }
  get nextFile() { return this.nextDecision ? undefined : this.book.files.find(f => this.pending(f)); }
  private discussing(ctx: Context) { return ctx.step?.endsWith("/proposal-review") === true; }

  canExamine(ctx: Context, kind: "decision" | "file") {
    return this.discussing(ctx) || Boolean(kind === "decision" ? this.nextDecision : this.nextFile);
  }

  private examiningDecision(ctx: Context, id: string) {
    if (this.discussing(ctx)) return this.require(this.book.decisions, id);
    const active = this.nextDecision;
    if (!active || active.id !== id) throw new Error("Not the current architectural decision");
    return active;
  }

  private examiningFile(ctx: Context, id: string) {
    if (this.discussing(ctx)) return this.require(this.book.files, id);
    const active = this.nextFile;
    if (!active || active.id !== id) throw new Error("Not the current file operation");
    return active;
  }

  private checkOrigins(decision: Decision, affected: string[]) {
    const origins = new Set(this.origins([decision]).requirements.map(r => r.id));
    const invalid = affected.find(key => !origins.has(key));
    if (invalid) throw new Error(invalid + " is not a requirement of " + decision.id);
  }

  private unfinished(item: Proposal) {
    this.reconsider(item);
    item.status = "PENDING";
    if ("mechanism" in item) this.filesFor([item]).forEach(f => this.revisit(f));
  }

  private async reviseExam(d: Decision, next: DecisionExam) {
    if (equal(d.examination, next)) return d.id;
    d.examination = next;
    this.unfinished(d);
    return this.commit(d.id);
  }

  architecturalFinding(ctx: Context, { decision_id, finding }: Submission<"set_decision_finding">) {
    const d = this.examiningDecision(ctx, decision_id);
    const { existing_capabilities, simpler_alternative, necessity, ...other } = finding;
    if (existing_capabilities?.available === null && existing_capabilities.limitation !== null) {
      throw new Error("A limitation requires an available capability.");
    }
    if (simpler_alternative && Boolean(simpler_alternative.alternative) !== Boolean(simpler_alternative.assessment)) {
      throw new Error("Supply both alternative and assessment or set both to null.");
    }
    const next: DecisionExam = { ...d.examination, ...other };
    if (existing_capabilities) next.existing_capabilities = existing_capabilities;
    if (simpler_alternative) next.simpler_alternative = simpler_alternative;
    if (necessity) next.necessity = { affected_requirements: d.examination?.necessity?.affected_requirements ?? [], ...necessity };
    return this.reviseExam(d, next);
  }

  affected(ctx: Context, input: Submission<"add_affected_requirement">, add: boolean) {
    const d = this.examiningDecision(ctx, input.decision_id);
    const id = input.requirement_id;
    const necessity = d.examination?.necessity;
    const affected = new Set(necessity?.affected_requirements);
    if (add) this.checkOrigins(d, [id]);
    if (add === affected.has(id)) throw new Error(d.id + ": " + id + (add ? " already listed" : " not listed"));
    if (add) affected.add(id);
    else affected.delete(id);
    return this.reviseExam(d, { ...d.examination, necessity: { ...necessity, affected_requirements: [...affected] } });
  }

  async fileFinding(ctx: Context, { file_id, finding }: Submission<"set_file_finding">) {
    const file = this.examiningFile(ctx, file_id);
    const exam = { ...file.examination, ...finding };
    if (equal(exam, file.examination)) return file_id;
    file.examination = exam;
    this.unfinished(file);
    return this.commit(file_id);
  }

  async assess(ctx: Context, input: Submission<"assess_file_contribution">) {
    const { file_id, contribution_id, ...evaluation } = input;
    const file = this.examiningFile(ctx, file_id);
    const claim = this.require(file.links, contribution_id);
    const id = claim.finding?.id ?? this.next("assessment");
    if (equal(claim.finding, { ...evaluation, id })) return id;
    claim.finding = { ...evaluation, id };
    this.unfinished(file);
    return this.commit(id);
  }

  private missing(item: Proposal) {
    const dimensions = "mechanism" in item ? architectural : placement;
    const absent = Object.keys(dimensions.properties).filter(k => !Object.hasOwn(item.examination ?? {}, k));
    if ("mechanism" in item) {
      const finding = item.examination?.necessity;
      if (finding && !finding.omission_consequence) absent.push("necessity.omission_consequence");
    } else {
      for (const claim of item.links) if (!claim.finding) absent.push("assessment for " + claim.id);
    }
    return absent;
  }

  private conclude(item: Proposal, accepting: boolean) {
    if ("mechanism" in item) this.checkOrigins(item, item.examination!.necessity!.affected_requirements);
    if (!accepting && item.approval === "APPROVED") return;
    if (!accepting && item.examination!.attention_required !== null) {
      item.status = "ATTENTION_REQUIRED";
      return;
    }
    item.status = "EXAMINED";
    if ("mechanism" in item) {
      for (const q of this.book.openDecisions) {
        if (q.status === "PROPOSED" && q.decision === item.id) {
          q.status = "RESOLVED_BY_MODEL";
          this.reconsider(q);
        }
      }
    }
  }

  private finish(item: Proposal) {
    const missing = this.missing(item);
    if (missing.length) throw new Error(missing.map(name => item.id + ": missing " + name).join("\n"));
    this.conclude(item, false);
    return this.commit(item.id + ": " + item.status);
  }

  finishDecision(ctx: Context, id: string) { return this.finish(this.examiningDecision(ctx, id)); }
  finishFile(ctx: Context, id: string) { return this.finish(this.examiningFile(ctx, id)); }

  approve(ctx: Context, { id, approval }: Approved) {
    const { requirements, openDecisions, decisions, files } = this.book;
    const records: (Requirement | Question | Proposal)[] = [...requirements, ...openDecisions];
    if (this.discussing(ctx)) records.push(...decisions, ...files);
    const entry = this.require(records, id);
    if ("links" in entry && approval === "APPROVED") {
      if (entry.status === "PENDING" || this.missing(entry).length) {
        throw new Error(id + ": submit a complete examination before approval.");
      }
      this.conclude(entry, true);
    }
    entry.approval = approval;
    return this.commit(id + ": " + approval);
  }

  render(theme: Theme) {
    const view = { theme, body: new Container() };
    this.line(view, theme.bold("Status legend"));
    this.line(view, theme.fg("success", "✓ Approved, resolved or examined"));
    this.line(view, theme.fg("warning", "○ Pending, open or proposed"));
    this.line(view, theme.fg("error", "! Attention or reassessment due"));
    this.line(view, theme.fg("muted", "Approval is separate from resolution and examination."));

    const { requirements, openDecisions, decisions, files } = this.book;
    this.heading(view, "\n━━  Architectural user requirements");
    for (const r of requirements) {
      this.renderTitle(view, r, r.statement);
      this.renderEvidence(view, r.source);
    }
    if (openDecisions.length) this.heading(view, "\n━━  Open decisions and resolutions");
    openDecisions.forEach(q => this.renderQuestion(view, q));
    if (decisions.length) this.heading(view, "\n━━  Architectural decisions");
    decisions.forEach(d => this.renderDecision(view, d));
    if (files.length) this.heading(view, "\n━━  File operations");
    files.forEach(f => this.renderFile(view, f));
    return view.body;
  }

  private renderStatus(view: View, value: string) {
    const label = value.replaceAll("_", " ");
    if (["APPROVED", "EXAMINED", "RESOLVED_BY_OWNER", "RESOLVED_BY_MODEL"].includes(value)) return view.theme.fg("success", "✓ " + label);
    if (["PENDING", "OPEN", "PROPOSED"].includes(value)) return view.theme.fg("warning", "○ " + label);
    return view.theme.fg("error", "! " + label);
  }

  private renderTitle(view: View, item: Requirement | Question | Decision | Declaration, name: string) {
    this.line(view, "\n" + view.theme.bold(item.id + "  " + name));
    let line = view.theme.fg("muted", "Approval: ") + this.renderStatus(view, item.approval);
    if ("status" in item) line += view.theme.fg("muted", "   ·   " + ("question" in item ? "Resolution: " : "Examination: ")) + this.renderStatus(view, item.status);
    this.line(view, line, 2);
    if (!("links" in item) || !item.examination) return;
    if (item.status === "REEXAMINATION_REQUIRED") this.line(view, view.theme.fg("muted", "Previous examination · findings below may have changed"), 2);
    const concern = item.examination.attention_required;
    if (!concern) return;
    if (item.status === "ATTENTION_REQUIRED") this.line(view, view.theme.fg("error", "! Attention required: ") + concern, 2);
    else this.renderField(view, item.status === "EXAMINED" ? "Reviewed concern" : "Previous concern", concern, 2);
  }

  private renderField(view: View, label: string, value: string | null | undefined, indent = 4, absent = "None") {
    if (value !== undefined) this.line(view, view.theme.fg("muted", label + ": ") + (value ?? view.theme.fg("muted", absent)), indent);
  }
  private renderGroup(view: View, label: string) { this.line(view, view.theme.bold(label), 2); }

  private renderEvidence(view: View, source: Requirement["source"]) {
    this.renderGroup(view, "Owner evidence");
    if ("document" in source) {
      this.renderField(view, "Document", source.document);
      this.renderField(view, "Passage", source.passage);
    } else if ("quote" in source) {
      this.renderField(view, "Model quote", source.model_quote);
      this.renderField(view, "Owner quote", source.quote);
    } else {
      this.renderField(view, "Question", source.question);
      this.renderField(view, "Owner selected", source.selection);
    }
  }

  private renderQuestion(view: View, q: Question) {
    this.renderTitle(view, q, q.question);
    if (q.needsReview) this.line(view, view.theme.fg("error", "! Reassessment required"), 2);
    this.renderField(view, "Originating requirement", q.requirement_id, 2);
    this.renderField(view, "Ambiguity", q.ambiguity, 2);
    this.renderField(view, "Answer", q.answer, 2);
    if (q.source) this.renderEvidence(view, q.source);
    this.renderField(view, "Decision", q.decision, 2);
    this.renderField(view, "Reaffirmed", q.reaffirmation, 2);
  }

  private renderDecision(view: View, d: Decision) {
    this.renderTitle(view, d, d.mechanism);
    this.renderField(view, "Operation", d.operation, 2);
    this.renderField(view, "Effects", d.effects, 2);
    this.renderGroup(view, "Contributions");
    for (const link of d.links) this.renderField(view, link.id + " · Contribution to " + this.target(link), link.contribution);
    const exam = d.examination;
    if (!exam) return;
    if (exam.necessity) {
      this.renderGroup(view, "Necessity");
      this.renderField(view, "If omitted", exam.necessity.omission_consequence);
      this.renderField(view, "Affected requirements", exam.necessity.affected_requirements.join(", ") || null);
    }
    if (exam.existing_capabilities) {
      this.renderGroup(view, "Existing capabilities");
      this.renderField(view, "Investigation", exam.existing_capabilities.investigation);
      this.renderField(view, "Available capabilities", exam.existing_capabilities.available, 4, "None found");
      this.renderField(view, "Limitation", exam.existing_capabilities.limitation);
    }
    if (exam.simpler_alternative) {
      this.renderGroup(view, "Simpler alternative");
      this.renderField(view, "Investigation", exam.simpler_alternative.investigation);
      this.renderField(view, "Alternative", exam.simpler_alternative.alternative, 4, "None found");
      this.renderField(view, "Assessment", exam.simpler_alternative.assessment ?? undefined);
    }
    if (exam.scope_compliance) {
      this.renderGroup(view, "Scope compliance");
      this.renderField(view, "Additional behavior", exam.scope_compliance.additional_behavior);
      this.renderField(view, "Assumptions", exam.scope_compliance.assumptions);
    }
    for (const [label, result] of [["Implementation coverage", exam.implementation_coverage],
      ["Undeclared mechanisms", exam.undeclared_mechanisms]] as const) {
      if (!result) continue;
      this.renderGroup(view, label);
      this.line(view, result.assessment, 4);
    }
  }

  private renderFile(view: View, file: Declaration) {
    this.renderTitle(view, file, file.operation + " " + [file.path, file.destination].filter(Boolean).join(" → "));
    this.renderField(view, "Change", file.change, 2);
    this.renderGroup(view, "Contributions");
    for (const claim of file.links) {
      this.renderField(view, claim.id + " · Contribution to " + claim.decision_id, claim.contribution);
      this.renderField(view, "Assessment", claim.finding?.assessment, 6);
      this.renderField(view, "Discrepancies", claim.finding?.discrepancies, 6);
    }
    const exam = file.examination;
    if (!exam) return;
    if (exam.placement) {
      this.renderGroup(view, "Placement");
      this.line(view, exam.placement.assessment, 4);
    }
    if (exam.proportionality) {
      this.renderGroup(view, "Proportionality");
      this.renderField(view, "Investigation", exam.proportionality.investigation);
      this.renderField(view, "Excess", exam.proportionality.excess);
      this.renderField(view, "Simpler alternative", exam.proportionality.simpler_alternative, 4, "None found");
    }
    if (exam.scope_compliance) {
      this.renderGroup(view, "Scope compliance");
      this.renderField(view, "Additional changes beyond scope", exam.scope_compliance.additional_changes);
    }
    if (exam.existing_functionality) {
      this.renderGroup(view, "Existing functionality");
      this.renderField(view, "Investigation", exam.existing_functionality.investigation);
      this.renderField(view, "Affected consumers", exam.existing_functionality.affected_consumers, 4, "None found");
      this.renderField(view, "Behavior to preserve", exam.existing_functionality.behavior_to_preserve, 4, "None identified");
      this.renderField(view, "Potential regressions", exam.existing_functionality.potential_regressions, 4, "None identified");
    }
  }

  private line(view: View, text: string, indent = 0) { view.body.addChild(new Text(text, indent, 0)); }
  private heading(view: View, title: string) { this.line(view, view.theme.fg("accent", view.theme.bold(title))); }
}

class Read extends ArtifactTool<typeof submissions.read> {
  readonly scope = "READ";
  readonly parameters = submissions.read;
  readonly description = new TextPrompt("Read the current questionnaire.").register("lightweight.questionnaire.read");

  run(ctx: ToolContext, input: Submission<"read">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.summary();
  }
}

const evidenceGuidance = "Cite an exact owner quote, absolute document path and passage, or question and owner selection. Prefer the owner's own substantive wording. If their reply depends on a proposal or question, pair source.quote with source.model_quote, an exact excerpt from the assistant message they answered. Never cite a bare acknowledgement in isolation. Preserve the owner's qualifications and corrections. The model quote provides context, not approval.";

class CreateRequirement extends ArtifactTool<typeof submissions.create_requirement> {
  readonly scope = "WRITE";
  readonly parameters = submissions.create_requirement;
  readonly description = new TextPrompt(
    "Record one explicit product requirement or constraint, not a development instruction. " + evidenceGuidance,
  ).register("lightweight.questionnaire.create_requirement");

  run(ctx: ToolContext, input: Submission<"create_requirement">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.requirement(ctx, input);
  }
}

class UpdateRequirement extends ArtifactTool<typeof submissions.update_requirement> {
  readonly scope = "WRITE";
  readonly parameters = submissions.update_requirement;
  readonly description = new TextPrompt(
    "Correct one existing requirement from owner evidence. Retain its ID. Reassess dependent records. " + evidenceGuidance,
  ).register("lightweight.questionnaire.update_requirement");

  run(ctx: ToolContext, input: Submission<"update_requirement">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const { requirement_id, ...change } = input;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.requirement(ctx, change, requirement_id);
  }
}

class RemoveRequirement extends ArtifactTool<typeof submissions.remove_requirement> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_requirement;
  readonly description = new TextPrompt(
    "Withdraw one requirement. Foreman removes unsupported dependents; reassess surviving records.",
  ).register("lightweight.questionnaire.remove_requirement");

  run(ctx: ToolContext, input: Submission<"remove_requirement">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.withdrawRequirement(input.requirement_id);
  }
}

class CreateOpenDecision extends ArtifactTool<typeof submissions.create_open_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.create_open_decision;
  readonly description = new TextPrompt(
    "Record one consequential product design or implementation choice tied to an existing requirement. Explain what is unresolved and how alternatives change the code or core behavior. Exclude routine details and development workflow.",
  ).register("lightweight.questionnaire.create_open_decision");

  run(ctx: ToolContext, input: Submission<"create_open_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.question(input);
  }
}

class UpdateOpenDecision extends ArtifactTool<typeof submissions.update_open_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.update_open_decision;
  readonly description = new TextPrompt(
    "Correct a question, ambiguity or origin. Actual edits reopen the question.",
  ).register("lightweight.questionnaire.update_open_decision");

  run(ctx: ToolContext, input: Submission<"update_open_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const { open_decision_id, ...change } = input;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.question(change, open_decision_id);
  }
}

class RemoveOpenDecision extends ArtifactTool<typeof submissions.remove_open_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_open_decision;
  readonly description = new TextPrompt(
    "Remove a question that no longer arises from an owner requirement.",
  ).register("lightweight.questionnaire.remove_open_decision");

  run(ctx: ToolContext, input: Submission<"remove_open_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.withdrawQuestion(input.open_decision_id);
  }
}

class ReaffirmOpenDecision extends ArtifactTool<typeof submissions.reaffirm_open_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.reaffirm_open_decision;
  readonly description = new TextPrompt(
    "Explain why this question and its current resolution still apply after changing the requirement.",
  ).register("lightweight.questionnaire.reaffirm_open_decision");

  run(ctx: ToolContext, input: Submission<"reaffirm_open_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.reaffirm(input.open_decision_id, input.reason);
  }
}

class RecordOwnerAnswer extends ArtifactTool<typeof submissions.record_owner_answer> {
  readonly scope = "WRITE";
  readonly parameters = submissions.record_owner_answer;
  readonly description = new TextPrompt(
    "Record one explicit owner answer. Do not treat a model proposal as an answer. " + evidenceGuidance,
  ).register("lightweight.questionnaire.record_owner_answer");

  run(ctx: ToolContext, input: Submission<"record_owner_answer">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.answer(ctx, input);
  }
}

class ProposeResolution extends ArtifactTool<typeof submissions.propose_resolution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.propose_resolution;
  readonly description = new TextPrompt(
    "Designate an already linked architectural decision as a proposed answer. This does not create links.",
  ).register("lightweight.questionnaire.propose_resolution");

  run(ctx: ToolContext, input: Submission<"propose_resolution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.propose(input.open_decision_id, input.decision_id);
  }
}

class RequestConsultation extends ArtifactTool<typeof submissions.request_consultation> {
  readonly scope = "WRITE";
  readonly parameters = submissions.request_consultation;
  readonly description = new TextPrompt("Flag one unresolved question for owner consultation.").register("lightweight.questionnaire.request_consultation");

  run(ctx: ToolContext, input: Submission<"request_consultation">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.consult(input.open_decision_id);
  }
}

class ReopenOpenDecision extends ArtifactTool<typeof submissions.reopen_open_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.reopen_open_decision;
  readonly description = new TextPrompt(
    "Reopen a question whose previous resolution no longer applies.",
  ).register("lightweight.questionnaire.reopen_open_decision");

  run(ctx: ToolContext, input: Submission<"reopen_open_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.reopen(input.open_decision_id);
  }
}

class CreateArchitecturalDecision extends ArtifactTool<typeof submissions.create_architectural_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.create_architectural_decision;
  readonly description = new TextPrompt(
    "Declare a mechanism, operation and effects. Add contributions separately.",
  ).register("lightweight.questionnaire.create_architectural_decision");

  run(ctx: ToolContext, input: Submission<"create_architectural_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.mechanism(input);
  }
}

class UpdateArchitecturalDecision extends ArtifactTool<typeof submissions.update_architectural_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.update_architectural_decision;
  readonly description = new TextPrompt(
    "Revise the mechanism, operation and effects by decision ID without changing contributions.",
  ).register("lightweight.questionnaire.update_architectural_decision");

  run(ctx: ToolContext, input: Submission<"update_architectural_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const { decision_id, ...change } = input;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.mechanism(change, decision_id);
  }
}

class RemoveArchitecturalDecision extends ArtifactTool<typeof submissions.remove_architectural_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_architectural_decision;
  readonly description = new TextPrompt(
    "Remove an obsolete mechanism by ID. Reassess the files and plan items that depended on it.",
  ).register("lightweight.questionnaire.remove_architectural_decision");

  run(ctx: ToolContext, input: Submission<"remove_architectural_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.withdrawDecision(input.decision_id);
  }
}

class CreateFileOperation extends ArtifactTool<typeof submissions.create_file_operation> {
  readonly scope = "WRITE";
  readonly parameters = submissions.create_file_operation;
  readonly description = new TextPrompt(
    "Declare a file operation and its change. Add contributions separately. Only rename requires a destination.",
  ).register("lightweight.questionnaire.create_file_operation");

  run(ctx: ToolContext, input: Submission<"create_file_operation">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.operation(ctx, input);
  }
}

class UpdateFileOperation extends ArtifactTool<typeof submissions.update_file_operation> {
  readonly scope = "WRITE";
  readonly parameters = submissions.update_file_operation;
  readonly description = new TextPrompt(
    "Revise a file operation by file_id without changing contributions.",
  ).register("lightweight.questionnaire.update_file_operation");

  run(ctx: ToolContext, input: Submission<"update_file_operation">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const { file_id, ...change } = input;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.operation(ctx, change, file_id);
  }
}

class RemoveFileOperation extends ArtifactTool<typeof submissions.remove_file_operation> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_file_operation;
  readonly description = new TextPrompt(
    "Remove an obsolete file declaration by file_id. This does not change the filesystem.",
  ).register("lightweight.questionnaire.remove_file_operation");

  run(ctx: ToolContext, input: Submission<"remove_file_operation">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.withdrawFile(input.file_id);
  }
}

class AddDecisionContribution extends ArtifactTool<typeof submissions.add_decision_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.add_decision_contribution;
  readonly description = new TextPrompt(
    "Link a decision to a requirement, an Open Decision or another Architectural Decision it supports. Returns a contribution ID.",
  ).register("lightweight.questionnaire.add_decision_contribution");

  run(ctx: ToolContext, input: Submission<"add_decision_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.connectDecision(input.decision_id, input.link);
  }
}

class UpdateDecisionContribution extends ArtifactTool<typeof submissions.update_decision_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.update_decision_contribution;
  readonly description = new TextPrompt("Change one architectural contribution by ID.").register("lightweight.questionnaire.update_decision_contribution");

  run(ctx: ToolContext, input: Submission<"update_decision_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.connectDecision(input.decision_id, input.link, input.contribution_id);
  }
}

class RemoveDecisionContribution extends ArtifactTool<typeof submissions.remove_decision_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_decision_contribution;
  readonly description = new TextPrompt("Remove one contribution without deleting its decision.").register("lightweight.questionnaire.remove_decision_contribution");

  run(ctx: ToolContext, input: Submission<"remove_decision_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.unlinkDecision(input.decision_id, input.contribution_id);
  }
}

class AddFileContribution extends ArtifactTool<typeof submissions.add_file_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.add_file_contribution;
  readonly description = new TextPrompt(
    "Link a file operation to one decision. Returns a contribution ID.",
  ).register("lightweight.questionnaire.add_file_contribution");

  run(ctx: ToolContext, input: Submission<"add_file_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.connectFile(input.file_id, input.link);
  }
}

class UpdateFileContribution extends ArtifactTool<typeof submissions.update_file_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.update_file_contribution;
  readonly description = new TextPrompt("Change one file contribution by ID.").register("lightweight.questionnaire.update_file_contribution");

  run(ctx: ToolContext, input: Submission<"update_file_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.connectFile(input.file_id, input.link, input.contribution_id);
  }
}

class RemoveFileContribution extends ArtifactTool<typeof submissions.remove_file_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_file_contribution;
  readonly description = new TextPrompt(
    "Remove one file contribution and its assessment, retaining the file operation.",
  ).register("lightweight.questionnaire.remove_file_contribution");

  run(ctx: ToolContext, input: Submission<"remove_file_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.unlinkFile(input.file_id, input.contribution_id);
  }
}

class SetApproval extends ArtifactTool<typeof submissions.set_approval> {
  readonly scope = "WRITE";
  readonly parameters = submissions.set_approval;
  readonly description = new TextPrompt(
    "Set individual approval after owner discussion, separately from any edits. APPROVED confirms the existing examination where applicable.",
  ).register("lightweight.questionnaire.set_approval");

  run(ctx: ToolContext, input: Submission<"set_approval">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.approve(ctx, input);
  }
}

class SetDecisionFinding extends ArtifactTool<typeof submissions.set_decision_finding> {
  readonly scope = "WRITE";
  readonly parameters = submissions.set_decision_finding;
  readonly description = new TextPrompt(
    "Record one architectural examination dimension or attention_required. Use null for absent findings.",
  ).register("lightweight.questionnaire.set_decision_finding");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "decision");
  }
  run(ctx: ToolContext, input: Submission<"set_decision_finding">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.architecturalFinding(ctx, input);
  }
}

class AddAffectedRequirement extends ArtifactTool<typeof submissions.add_affected_requirement> {
  readonly scope = "WRITE";
  readonly parameters = submissions.add_affected_requirement;
  readonly description = new TextPrompt(
    "Add one requirement reached directly, through an Open Decision or through supported Architectural Decisions to the necessity finding.",
  ).register("lightweight.questionnaire.add_affected_requirement");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "decision");
  }
  run(ctx: ToolContext, input: Submission<"add_affected_requirement">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.affected(ctx, input, true);
  }
}

class RemoveAffectedRequirement extends ArtifactTool<typeof submissions.remove_affected_requirement> {
  readonly scope = "WRITE";
  readonly parameters = submissions.remove_affected_requirement;
  readonly description = new TextPrompt("Remove one affected requirement from the necessity finding.").register("lightweight.questionnaire.remove_affected_requirement");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "decision");
  }
  run(ctx: ToolContext, input: Submission<"remove_affected_requirement">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.affected(ctx, input, false);
  }
}

class FinishDecision extends ArtifactTool<typeof submissions.finish_decision> {
  readonly scope = "WRITE";
  readonly parameters = submissions.finish_decision;
  readonly description = new TextPrompt(
    "Validate and finish the architectural examination without approving the decision.",
  ).register("lightweight.questionnaire.finish_decision");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "decision");
  }
  run(ctx: ToolContext, input: Submission<"finish_decision">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.finishDecision(ctx, input.decision_id);
  }
}

class SetFileFinding extends ArtifactTool<typeof submissions.set_file_finding> {
  readonly scope = "WRITE";
  readonly parameters = submissions.set_file_finding;
  readonly description = new TextPrompt(
    "Record one file examination dimension or attention_required. Use null for absent findings.",
  ).register("lightweight.questionnaire.set_file_finding");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "file");
  }
  run(ctx: ToolContext, input: Submission<"set_file_finding">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.fileFinding(ctx, input);
  }
}

class AssessFileContribution extends ArtifactTool<typeof submissions.assess_file_contribution> {
  readonly scope = "WRITE";
  readonly parameters = submissions.assess_file_contribution;
  readonly description = new TextPrompt(
    "Assess one contribution by contribution_id. Preserve its assessment ID on revision.",
  ).register("lightweight.questionnaire.assess_file_contribution");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "file");
  }
  run(ctx: ToolContext, input: Submission<"assess_file_contribution">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.assess(ctx, input);
  }
}

class FinishFile extends ArtifactTool<typeof submissions.finish_file> {
  readonly scope = "WRITE";
  readonly parameters = submissions.finish_file;
  readonly description = new TextPrompt(
    "Validate and finish the file examination without approving the file operation.",
  ).register("lightweight.questionnaire.finish_file");

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.canExamine(ctx, "file");
  }
  run(ctx: ToolContext, input: Submission<"finish_file">) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.finishFile(ctx, input.file_id);
  }
}
