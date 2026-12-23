import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, resolve, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Type, type Static, type TProperties, type TSchema } from "typebox";
import { Artifact, type Context, type Step } from "../../api.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { ImplementationPlan, Plan } from "./artifacts.ts";
import { questionnaireView } from "./artifact-views.ts";
import { deficiencies } from "./examination.ts";
import { empty, readOnly, selection, text, tool } from "./tools.ts";
import { planningPrompts } from "./prompts.ts";

export function record<T extends TProperties>(fields: T) {
  return Type.Object(fields, { additionalProperties: false });
}

export function prose(maxLength: number) { return Type.String({ pattern: "\\S", maxLength }); }
const excerpt = prose(500);
const documentPath = Type.String({ maxLength: 500, pattern: String.raw`^\S(?:[^\r\n]*\S)?$` });
const source = Type.Union([
  record({ quote: excerpt }),
  record({ document: documentPath, passage: excerpt }),
  record({ question: excerpt, selection: excerpt }),
]);
const requirement = record({ statement: prose(250), source });

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

async function verifyOwnerSource(ctx: Context<Planning>, evidence: Static<typeof source>) {
  if ("quote" in evidence) {
    const quote = normalize(evidence.quote);
    for (const message of ctx.userMessages()) {
      if (normalize(message).includes(quote)) return;
    }
    throw new Error("Quote not found in a user message on the current session branch. Cite the owner's exact words.");
  }
  if ("document" in evidence) {
    const { document, passage } = evidence;
    if (!isAbsolute(document)) throw new Error("Provide an absolute document path, without section or line numbers.");
    const content = await readFile(document, "utf8");
    if (!normalize(content).includes(normalize(passage))) {
      throw new Error(`Passage not found in ${document}. Cite the exact text of the document.`);
    }
  }
}

const requirementId = Type.String({ pattern: "^R[0-9]{3,}$" });
const openDecisionId = Type.String({ pattern: "^O[0-9]{3,}$" });
const openDecision = record({ requirement_id: requirementId, question: prose(200), ambiguity: prose(300) });
const target = record({ open_decision_id: openDecisionId });
const decisionId = Type.String({ pattern: "^D[0-9]{3,}$" });
const contribution = prose(400);
const link = Type.Union([
  record({ requirement_id: requirementId, contribution }),
  record({ open_decision_id: openDecisionId, contribution }),
]);
const decision = record({
  mechanism: prose(300), operation: prose(750), effects: prose(500),
  links: Type.Array(link, { minItems: 1 }),
});
const finding = (limit: number) => Type.Union([Type.Null(), prose(limit)]);
const assessment = record({ assessment: prose(750) });
const decisionExamination = record({
  necessity: record({ omission_consequence: prose(750), affected_requirements: Type.Array(requirementId) }),
  existing_capabilities: record({ investigation: prose(750), available: finding(750), limitation: finding(750) }),
  simpler_alternative: record({ investigation: prose(750), alternative: finding(500), assessment: finding(750) }),
  scope_compliance: record({ additional_behavior: finding(500), assumptions: finding(500) }),
  implementation_coverage: assessment,
  undeclared_mechanisms: assessment,
  attention_required: finding(750),
});
const fileId = Type.String({ pattern: "^F[0-9]{3,}$" });
const file = record({
  path: text, operation: Type.Union([Type.Literal("create"), Type.Literal("modify"), Type.Literal("delete"), Type.Literal("rename")]),
  destination: Type.Optional(text), change: prose(1000),
  links: Type.Array(record({ decision_id: decisionId, contribution: prose(500) }), { minItems: 1 }),
});
const fileExamination = record({
  contributions: Type.Array(record({
    decision_id: decisionId, assessment: prose(750), discrepancies: finding(750),
  }), { minItems: 1 }),
  placement: assessment,
  proportionality: record({ investigation: prose(750), excess: finding(750), simpler_alternative: finding(750) }),
  scope_compliance: record({ additional_changes: finding(750) }),
  existing_functionality: record({
    investigation: prose(750), affected_consumers: finding(750),
    behavior_to_preserve: finding(750), potential_regressions: finding(750),
  }),
  attention_required: finding(750),
});
type FileOperation = Static<typeof file>;
const approval = Type.Union([Type.Literal("PENDING"), Type.Literal("APPROVED"), Type.Literal("REEXAMINATION_REQUIRED")]);
type Reviewable = { id: string; approval: Static<typeof approval> };
export type Requirement = Static<typeof requirement> & Reviewable;
export type OpenDecision = Static<typeof openDecision> & Reviewable & {
  status: "OPEN" | "PROPOSED" | "CONSULTATION_REQUIRED" | "RESOLVED_BY_OWNER" | "RESOLVED_BY_MODEL";
  decision?: string;
  answer?: string;
  source?: Static<typeof source>;
  needsReview?: boolean;
  reaffirmation?: string;
};
type Examined<T> = Reviewable & {
  status: "PENDING" | "REEXAMINATION_REQUIRED" | "EXAMINED" | "ATTENTION_REQUIRED";
  examination?: T;
};
export type Decision = Static<typeof decision> & Examined<Static<typeof decisionExamination>>;
export type Declaration = FileOperation & Examined<Static<typeof fileExamination>>;
export interface Questionnaire {
  requirements: Requirement[];
  openDecisions: OpenDecision[];
  decisions: Decision[];
  files: Declaration[];
}
export interface Planning {
  book: Questionnaire;
  plan?: Plan;
  planSequence: number;
  progress: Record<string, boolean>;
  sequence: { requirement: number; openDecision: number; decision: number; file: number };
}
export function initialPlanning(): Planning {
  return { book: { requirements: [], openDecisions: [], decisions: [], files: [] },
    planSequence: 0, progress: {}, sequence: { requirement: 0, openDecision: 0, decision: 0, file: 0 } };
}
export const detail = (value: unknown) => JSON.stringify(value, null, 2);
export const at = (ctx: Context<unknown>, name: string) => ctx.step?.endsWith(`/${name}`) === true;
export const outstanding = (r: Decision | Declaration) => r.status === "PENDING" || r.status === "REEXAMINATION_REQUIRED";
export function currentFile(book: Questionnaire) {
  return book.decisions.some(outstanding) ? undefined : book.files.find(outstanding);
}
export function byId<T extends { id: string }>(list: T[], id: string): T {
  const item = list.find(r => r.id === id);
  if (!item) throw new Error(`Unknown record: ${id}`);
  return item;
}
function replace<T extends { id: string }>(list: T[], record: T) {
  const index = list.findIndex(r => r.id === record.id);
  if (index < 0) list.push(record);
  else list[index] = record;
}

export const linkTarget = (target: Static<typeof link>) =>
  "requirement_id" in target ? target.requirement_id : target.open_decision_id;

export function origins(book: Questionnaire, decisions: Decision[]) {
  const targets = new Set(decisions.flatMap(item => item.links.map(linkTarget)));
  const openDecisions = book.openDecisions.filter(question => targets.has(question.id));
  for (const question of openDecisions) targets.add(question.requirement_id);
  const requirements = book.requirements.filter(requirement => targets.has(requirement.id));
  return { requirements, openDecisions };
}

function linksTo(decision: Decision, id: string) {
  return decision.links.some(link => linkTarget(link) === id);
}

export function missingLinks(book: Questionnaire, proposal: Static<typeof decision>) {
  return proposal.links.filter(link => "requirement_id" in link
    ? !book.requirements.some(r => r.id === link.requirement_id)
    : !book.openDecisions.some(o => o.id === link.open_decision_id)).map(linkTarget);
}

export function fileLinksTo(file: Declaration, id: string) {
  return file.links.some(link => link.decision_id === id);
}

export function missingFileLinks(book: Questionnaire, file: FileOperation) {
  return file.links.map(link => link.decision_id).filter(id => !book.decisions.some(d => d.id === id));
}

export function checkRelativePath(path: string) {
  const parts = path.split(/[\\/]/);
  if (win32.parse(path).root || /[*?\r\n]/.test(path) || parts.includes("..") || !parts.at(-1) || parts.at(-1) === ".") {
    throw new Error(`Expected one repository-relative file path without wildcards: ${path}`);
  }
}

async function checkPath(root: string, path: string, mustExist: boolean) {
  checkRelativePath(path);
  let entry;
  try {
    entry = await lstat(resolve(root, path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (mustExist) {
    if (!entry) throw new Error(`File does not exist: ${path}`);
    if (!entry.isFile() && !entry.isSymbolicLink()) throw new Error(`Expected a file: ${path}`);
  } else if (entry) throw new Error(`Path already exists: ${path}`);
}

async function checkOperation(ctx: Context<Planning>, input: FileOperation, previous?: Declaration) {
  const { operation, path, destination } = input;
  if (operation === "rename" && !destination) throw new Error(`Missing destination for ${path}`);
  if (operation !== "rename" && destination !== undefined) throw new Error("Only rename accepts a destination.");
  // On repeat the original operation may already have been carried out.
  if (ctx.repeating && previous?.operation === operation && previous.path === path && previous.destination === destination) return;
  const root = ctx.tree ?? ctx.cwd;
  await checkPath(root, path, operation !== "create");
  if (destination) await checkPath(root, destination, false);
}

export class QuestionnaireArtifact extends Artifact<Planning> {
  readonly label = "Questionnaire";
  readonly description = "Requirements, open questions, architectural decisions and proposed file operations with their justifications.";
  book!: Questionnaire;
  sequence!: Planning["sequence"];

  load(state: Planning) {
    this.book = structuredClone(state.book);
    this.sequence = { ...state.sequence };
  }
  save(state: Planning) {
    state.book = this.book;
    state.sequence = this.sequence;
  }
  get content() {
    const { requirements, openDecisions, decisions, files } = this.book;
    return requirements.length || openDecisions.length || decisions.length || files.length ? this.book : undefined;
  }
  render(theme: Theme) { return questionnaireView(this.book, theme); }
  complete() { return !deficiencies(this).length; }

  createRequirement(input: Static<typeof requirement>) {
    const id = "R" + String(++this.sequence.requirement).padStart(3, "0");
    this.book.requirements.push({ id, ...input, approval: "PENDING" });
    return id;
  }
  changeRequirement(id: string, input: Static<typeof requirement>) {
    const { book } = this;
    const previous = byId(book.requirements, id);
    const updated = { id, ...input, approval: previous.approval };
    if (isDeepStrictEqual(previous, updated)) return;
    invalidateApproval(updated);
    replace(book.requirements, updated);
    const affected = new Set([id]);
    for (const item of book.openDecisions) {
      if (item.requirement_id !== id) continue;
      affected.add(item.id);
      invalidateApproval(item);
      item.needsReview = true;
      delete item.reaffirmation;
    }
    this.invalidate(this.linkedDecisions(affected), [], [id]);
  }
  private linkedDecisions(targets: Set<string>) {
    return this.book.decisions.filter(d => d.links.some(link => targets.has(linkTarget(link)))).map(d => d.id);
  }
  removeRequirement(id: string) {
    const { book } = this;
    const item = byId(book.requirements, id);
    book.requirements.splice(book.requirements.indexOf(item), 1);
    const removed = new Set([id]);
    for (const question of book.openDecisions) {
      if (question.requirement_id === id) removed.add(question.id);
    }
    this.invalidate([], [], [id]);
    this.removeTargets(removed);
    return id;
  }
  removeQuestion(id: string) {
    byId(this.book.openDecisions, id);
    this.removeTargets(new Set([id]));
    return id;
  }
  private removeTargets(removed: Set<string>) {
    const { book } = this;
    book.openDecisions = book.openDecisions.filter(question => !removed.has(question.id));
    for (const id of this.linkedDecisions(removed)) {
      const item = byId(book.decisions, id);
      item.links = item.links.filter(link => !removed.has(linkTarget(link)));
      if (!item.links.length) this.removeDecision(id);
      else {
        this.changeMechanism(id);
        if (item.examination) {
          const { requirements } = origins(book, [item]);
          const { necessity } = item.examination;
          necessity.affected_requirements = necessity.affected_requirements.filter(r => requirements.some(req => req.id === r));
        }
      }
    }
  }
  recordOpenDecision(input: Static<typeof openDecision>, id?: string) {
    const { requirements, openDecisions } = this.book;
    byId(requirements, input.requirement_id);
    const previous = id ? byId(openDecisions, id) : undefined;
    if (previous) {
      if (previous.requirement_id === input.requirement_id && previous.question === input.question &&
          previous.ambiguity === input.ambiguity) throw new Error("Unchanged open decision. Reaffirm it with a reason instead.");
      this.invalidate(this.linkedDecisions(new Set([previous.id])), []);
    }
    const assigned = previous?.id ?? "O" + String(++this.sequence.openDecision).padStart(3, "0");
    replace(openDecisions, { id: assigned, ...input, status: "OPEN", approval: revisedApproval(previous) });
    return assigned;
  }
  recordDecision(input: Static<typeof decision>, id?: string) {
    const { book } = this;
    const missing = missingLinks(book, input);
    if (missing.length) throw new Error(`Unknown architectural link targets: ${missing.join(", ")}`);
    if (id) byId(book.decisions, id);
    else id = "D" + String(++this.sequence.decision).padStart(3, "0");
    if (revise(book.decisions, { id, ...input })) this.changeMechanism(id);
    return id;
  }
  removeDecision(id: string) {
    const { book } = this;
    const item = byId(book.decisions, id);
    this.changeMechanism(id);
    for (const question of book.openDecisions) {
      if (question.decision === id) this.changeResolution(question.id, { status: "OPEN" });
    }
    book.decisions.splice(book.decisions.indexOf(item), 1);
    for (const file of book.files) {
      if (!fileLinksTo(file, id)) continue;
      file.links = file.links.filter(link => link.decision_id !== id);
      if (file.examination) {
        file.examination.contributions = file.examination.contributions.filter(link => link.decision_id !== id);
      }
    }
    book.files = book.files.filter(file => file.links.length);
    return id;
  }
  async recordFile(ctx: Context<Planning>, input: FileOperation, id?: string) {
    const { book } = this;
    const previous = id ? byId(book.files, id) : undefined;
    const missing = missingFileLinks(book, input);
    if (missing.length) throw new Error(`Missing architectural decisions: ${missing.join(", ")}`);
    await checkOperation(ctx, input, previous);
    const assigned = previous?.id ?? "F" + String(++this.sequence.file).padStart(3, "0");
    if (revise(book.files, { id: assigned, ...input })) {
      this.reexamineLinkedDecisions(previous ? [previous, input] : [input]);
      this.invalidate([], [assigned]);
      const file = byId(book.files, assigned);
      if (file.examination && !matchingContributions(file, file.examination)) delete file.examination;
    }
    return assigned;
  }
  removeFile(id: string) {
    const { book } = this;
    const item = byId(book.files, id);
    this.reexamineLinkedDecisions([item]);
    this.invalidate([], [id]);
    book.files.splice(book.files.indexOf(item), 1);
    return id;
  }
  private changeMechanism(id: string) {
    this.invalidate([id], []);
    this.reexamineLinkedDecisions(this.book.files.filter(file => fileLinksTo(file, id)));
  }
  // Coverage and undeclared-mechanism findings depend on the file and its other declared mechanisms.
  // Refresh those examinations without reopening unrelated plan items or other files.
  private reexamineLinkedDecisions(files: FileOperation[]) {
    const linked = new Set(files.flatMap(file => file.links.map(link => link.decision_id)));
    for (const item of this.book.decisions) {
      if (linked.has(item.id)) reexamine(item);
    }
  }
  private invalidate(decisions: string[], files: string[], requirements: string[] = []) {
    const { book } = this;
    const affected = new Set(files);
    for (const id of decisions) {
      const item = byId(book.decisions, id);
      reexamine(item);
      for (const choice of book.openDecisions) {
        if (choice.decision !== id) continue;
        if (choice.status === "RESOLVED_BY_MODEL" || !linksTo(item, choice.id)) {
          this.changeResolution(choice.id, { status: "OPEN" });
        }
      }
    }
    for (const id of files) byId(book.files, id);
    for (const file of book.files) {
      if (!affected.has(file.id) && !file.links.some(link => decisions.includes(link.decision_id))) continue;
      affected.add(file.id);
      reexamine(file);
    }
    this.invalidateProgress(new Set([...requirements, ...decisions, ...affected]));
  }
  changeResolution(id: string, details: Resolution) {
    const { book } = this;
    const item = byId(book.openDecisions, id);
    byId(book.requirements, item.requirement_id);
    if (item.status === details.status && item.answer === details.answer && item.decision === details.decision &&
        isDeepStrictEqual(item.source, details.source)) return id;
    invalidateApproval(item);
    for (const decision of book.decisions) {
      if (!linksTo(decision, id)) continue;
      reexamine(decision);
      reexamineLinkedFiles(book, decision.id);
    }
    delete item.decision;
    delete item.answer;
    delete item.source;
    Object.assign(item, details);
    this.invalidateProgress(new Set([id]));
    return id;
  }
  private invalidateProgress(affected: Set<string>) {
    const plan = this.artifacts.find<ImplementationPlan>("plan");
    if (plan?.content) {
      plan.invalidate(affected);
      this.artifacts.save(plan);
    }
  }
}

export const questionnaire = (ctx: Context<unknown>) => ctx.artifacts.get<QuestionnaireArtifact>("questionnaire");
function revisedApproval(item?: Reviewable): Reviewable["approval"] {
  return item && item.approval !== "PENDING" ? "REEXAMINATION_REQUIRED" : "PENDING";
}
function invalidateApproval(item: Reviewable) {
  item.approval = revisedApproval(item);
}
function reexamine(item: Decision | Declaration) {
  invalidateApproval(item);
  if (!outstanding(item)) item.status = "REEXAMINATION_REQUIRED";
}

export function scopeIssues(book: Questionnaire) {
  const issues: string[] = [];
  if (!book.requirements.length) issues.push("Record the owner's requirements");
  for (const item of book.openDecisions) {
    if (!book.requirements.some(r => r.id === item.requirement_id)) {
      issues.push(`${item.id}: missing requirement ${item.requirement_id}. Remove or correct this open decision.`);
    } else if (item.needsReview) issues.push(`${item.id}: amend, remove or reaffirm after changing ${item.requirement_id}.`);
  }
  return issues;
}

function revise<T extends Decision | Declaration>(records: T[], item: Omit<T, "status" | "examination" | "approval">): boolean {
  const old = records.find(r => r.id === item.id);
  if (old && isDeepStrictEqual(proposal(old), item)) return false;
  const revised = { ...item, ...(old?.examination && { examination: old.examination }), approval: revisedApproval(old),
    status: old && old.status !== "PENDING" ? "REEXAMINATION_REQUIRED" : "PENDING" } as T;
  replace(records, revised);
  return true;
}

export function proposal(item: Decision | Declaration) {
  const { status, examination, approval, ...fields } = item;
  return fields;
}

const proposalReview = (ctx: Context<Planning>) => at(ctx, "proposal-review");
const reviewing = (ctx: Context<Planning>) =>
  at(ctx, "scope-review") || proposalReview(ctx) || (at(ctx, "discussion") && ctx.repeating);
const canChangeRequirements = (ctx: Context<Planning>) =>
  (at(ctx, "requirements") || reviewing(ctx)) && !!ctx.artifacts.find("questionnaire");
const canChangeQuestions = (ctx: Context<Planning>) =>
  (at(ctx, "open-decisions") || reviewing(ctx)) && !!ctx.artifacts.find("questionnaire");
const canChangeDecisions = (ctx: Context<Planning>) => at(ctx, "architecture") || proposalReview(ctx);
const canChangeFiles = (ctx: Context<Planning>) => at(ctx, "files") || proposalReview(ctx);
const canResolve = (ctx: Context<Planning>) => canChangeQuestions(ctx) || at(ctx, "architecture") || at(ctx, "files");

function scopeTool<T extends TSchema>(description: string, schema: T, available: (ctx: Context<Planning>) => boolean,
  apply: (doc: QuestionnaireArtifact, input: Static<T>, ctx: Context<Planning>) => string | Promise<string>) {
  return tool<Planning, T>(description, schema, async (ctx, input) => {
    const doc = questionnaire(ctx);
    const message = await apply(doc, input, ctx);
    ctx.artifacts.save(doc);
    return { message };
  }, available);
}

type Resolution = Pick<OpenDecision, "status" | "answer" | "source" | "decision">;

function reexamineLinkedFiles(book: Questionnaire, id: string) {
  for (const file of book.files) if (fileLinksTo(file, id)) reexamine(file);
}

function recordExamination<T extends { attention_required: string | null }>(item: Examined<T>, input: T) {
  if (item.approval === "APPROVED" && isDeepStrictEqual(item.examination, input)) return `${item.id}: ${item.status}`;
  invalidateApproval(item);
  item.examination = input;
  item.status = input.attention_required === null ? "EXAMINED" : "ATTENTION_REQUIRED";
  return `${item.id}: ${item.status}`;
}

function resolveProposals(book: Questionnaire, decision: Decision) {
  if (decision.status !== "EXAMINED") return;
  for (const question of book.openDecisions) {
    if (question.decision !== decision.id || question.status !== "PROPOSED") continue;
    question.status = "RESOLVED_BY_MODEL";
    invalidateApproval(question);
  }
}

function checkOrigins(book: Questionnaire, item: Decision, examination: Static<typeof decisionExamination>) {
  const { requirements } = origins(book, [item]);
  for (const id of examination.necessity.affected_requirements) {
    if (!requirements.some(r => r.id === id)) throw new Error(`${id} is not a requirement of ${item.id}`);
  }
}

function matchingContributions(item: Declaration, examination: Static<typeof fileExamination>) {
  return examination.contributions.length === item.links.length &&
    item.links.every((link, index) => examination.contributions[index].decision_id === link.decision_id);
}

export function approvalTool() {
  return scopeTool("Set individual approval after owner discussion, separately from any edits. APPROVED confirms the existing examination where applicable.",
    record({ id: Type.Union([requirementId, openDecisionId, decisionId, fileId]), approval }),
    ctx => !!ctx.artifacts.find("questionnaire"),
    ({ book }, { id, approval }, ctx) => {
      const records: (Requirement | OpenDecision | Decision | Declaration)[] = [...book.requirements, ...book.openDecisions];
      if (proposalReview(ctx)) records.push(...book.decisions, ...book.files);
      const item = byId(records, id);
      if (approval === "APPROVED" && "links" in item) {
        if (!item.examination) throw new Error(`${id}: submit a complete examination before approval.`);
        if ("mechanism" in item) checkOrigins(book, item, item.examination);
        // Explicit acceptance also clears a flag or confirms an existing examination after amendment.
        item.status = "EXAMINED";
        if ("mechanism" in item) resolveProposals(book, item);
      }
      item.approval = approval;
      return `${id}: ${approval}`;
    });
}

export function decisionExaminationTool() {
  return scopeTool("Examine the current architectural decision. Submit all six checks and attention_required, using null for absent findings.",
    record({ decision_id: decisionId, ...decisionExamination.properties }),
    ctx => proposalReview(ctx) || questionnaire(ctx).book.decisions.some(outstanding),
    ({ book }, { decision_id, ...input }, ctx) => {
      const item = proposalReview(ctx) ? byId(book.decisions, decision_id) : book.decisions.find(outstanding);
      if (item?.id !== decision_id) throw new Error("Not the current architectural decision");
      const { existing_capabilities: capabilities, simpler_alternative: simpler } = input;
      if (capabilities.available === null && capabilities.limitation !== null) {
        throw new Error("A limitation requires an available capability.");
      }
      if ((simpler.alternative === null) !== (simpler.assessment === null)) {
        throw new Error("Supply both alternative and assessment or set both to null.");
      }
      checkOrigins(book, item, input);
      // A file examination relies on the linked architectural findings, not just the mechanism.
      if (!isDeepStrictEqual(item.examination, input)) reexamineLinkedFiles(book, item.id);
      const message = recordExamination(item, input);
      resolveProposals(book, item);
      return message;
    });
}

export function fileExaminationTool() {
  return scopeTool("Examine the current file operation. Assess every declared contribution in order, including repeated decision IDs. Include all fields and use null for absent findings.",
    record({ file_id: fileId, ...fileExamination.properties }),
    ctx => proposalReview(ctx) || !!currentFile(questionnaire(ctx).book),
    ({ book }, { file_id, ...input }, ctx) => {
      const item = proposalReview(ctx) ? byId(book.files, file_id) : currentFile(book);
      if (item?.id !== file_id) throw new Error("Not the current file operation");
      if (!matchingContributions(item, input)) {
        const expected = item.links.map(link => link.decision_id).join(", ");
        throw new Error(`${item.id}: assess each contribution in declaration order: ${expected}`);
      }
      return recordExamination(item, input);
    });
}

export function planningFeatures(): Pick<Step<Planning>, "selection" | "workerTools" | "tools" | "settings"> {
  return {
    settings: { planningTools: { label: "Planning tools", initial: readOnly, tools: true } },
    selection: (ctx, original) => selection(ctx.settings.planningTools as string[], [...original, ...ctx.activeTools]),
    workerTools: ctx => [...ctx.settings.planningTools as string[], "subagent"],
    tools: {
      foreman_create_requirement: scopeTool("Record one explicit commitment with an exact user quote, absolute document path and passage, or owner selection.",
        requirement, canChangeRequirements, async (doc, input, ctx) => {
          await verifyOwnerSource(ctx, input.source);
          return doc.createRequirement(input);
        }),
      foreman_update_requirement: scopeTool("Correct one existing requirement from owner evidence. Retain its ID. Reassess dependent records.",
        record({ requirement_id: requirementId, ...requirement.properties }), canChangeRequirements,
        async (doc, { requirement_id, statement, source }, ctx) => {
          await verifyOwnerSource(ctx, source);
          doc.changeRequirement(requirement_id, { statement, source });
          return requirement_id;
        }),
      foreman_remove_requirement: scopeTool("Withdraw one requirement. Foreman removes unsupported dependents; reassess surviving records.",
        record({ requirement_id: requirementId }), canChangeRequirements, (doc, { requirement_id }) => doc.removeRequirement(requirement_id)),
      foreman_create_open_decision: scopeTool("Record one question about a material gap in an existing requirement. Explain exactly what is unspecified.", openDecision,
        canChangeQuestions, (doc, input) => doc.recordOpenDecision(input)),
      foreman_update_open_decision: scopeTool("Correct one question, its specific ambiguity and originating requirement. This reopens the question.",
        record({ ...target.properties, ...openDecision.properties }), canChangeQuestions, (doc, { open_decision_id, ...input }) =>
          doc.recordOpenDecision(input, open_decision_id)),
      foreman_remove_open_decision: scopeTool("Remove a question that no longer arises from an owner requirement.",
        target, canChangeQuestions, (doc, { open_decision_id }) => doc.removeQuestion(open_decision_id)),
      foreman_reaffirm_open_decision: scopeTool("Explain why this question and its current resolution still apply after changing the requirement.",
        record({ ...target.properties, reason: prose(300) }), canChangeQuestions, ({ book }, { open_decision_id, reason }) => {
          const item = byId(book.openDecisions, open_decision_id);
          byId(book.requirements, item.requirement_id);
          if (!item.needsReview) throw new Error(`${item.id}: no reassessment due`);
          invalidateApproval(item);
          item.reaffirmation = reason;
          delete item.needsReview;
          return item.id;
        }),
      foreman_record_owner_answer: scopeTool("Record one explicit owner answer with an exact user quote, absolute document path and passage, or owner selection. Do not treat a model proposal as an answer.",
        record({ ...target.properties, answer: prose(250), source }), canResolve, async (doc, input, ctx) => {
          await verifyOwnerSource(ctx, input.source);
          return doc.changeResolution(input.open_decision_id, { status: "RESOLVED_BY_OWNER", answer: input.answer, source: input.source });
        }),
      foreman_propose_resolution: scopeTool("Designate an already linked architectural decision as a proposed answer. This does not create links.",
        record({ ...target.properties, decision_id: decisionId }), canResolve, (doc, input) => {
          const linked = byId(doc.book.decisions, input.decision_id);
          if (!linksTo(linked, input.open_decision_id)) {
            throw new Error(`${linked.id} must be active and linked to ${input.open_decision_id}`);
          }
          const status = linked.status === "EXAMINED" ? "RESOLVED_BY_MODEL" : "PROPOSED";
          return doc.changeResolution(input.open_decision_id, { status, decision: linked.id });
        }),
      foreman_request_consultation: scopeTool("Flag one unresolved question for owner consultation.", target, canResolve,
        (doc, input) => doc.changeResolution(input.open_decision_id, { status: "CONSULTATION_REQUIRED" })),
      foreman_reopen_open_decision: scopeTool("Reopen a question whose previous resolution no longer applies.", target, canResolve,
        (doc, input) => doc.changeResolution(input.open_decision_id, { status: "OPEN" })),
      foreman_create_architectural_decision: scopeTool("Declare one mechanism with its operation, effects and a contribution for each link.",
        decision, canChangeDecisions, (doc, input) => doc.recordDecision(input)),
      foreman_update_architectural_decision: scopeTool("Revise one mechanism by ID. Submit the complete decision including all links and contributions.",
        record({ decision_id: decisionId, ...decision.properties }), canChangeDecisions,
        (doc, { decision_id, ...input }) => doc.recordDecision(input, decision_id)),
      foreman_remove_architectural_decision: scopeTool("Remove an obsolete mechanism by ID. Reassess the files and plan items that depended on it.",
        record({ decision_id: decisionId }), canChangeDecisions,
        (doc, { decision_id }) => doc.removeDecision(decision_id)),
      foreman_create_file_operation: scopeTool("Declare one file operation with a specific change and a contribution per architectural decision. Only rename requires a destination.",
        file, canChangeFiles, (doc, input, ctx) => doc.recordFile(ctx, input)),
      foreman_update_file_operation: scopeTool("Revise one file operation by file_id. Submit the complete operation, including all links.",
        record({ file_id: fileId, ...file.properties }), canChangeFiles,
        (doc, { file_id, ...input }, ctx) => doc.recordFile(ctx, input, file_id)),
      foreman_remove_file_operation: scopeTool("Remove an obsolete file declaration by file_id. This does not change the filesystem.",
        record({ file_id: fileId }), canChangeFiles, (doc, { file_id }) => doc.removeFile(file_id)),
      foreman_questionnaire: tool("Read the current questionnaire.", empty,
        ctx => ({ message: detail({ questionnaire: questionnaire(ctx).book }) }), ctx => !!ctx.artifacts.find("questionnaire")),
    },
  };
}
