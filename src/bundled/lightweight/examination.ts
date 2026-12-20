import { prompt, prompts, type Context, type Guide, type Registration, type Step } from "../../api.ts";
import { ref } from "./ids.ts";
import { active, detail, outstanding, pending, planningFeatures, questionnaire, type Planning } from "./questionnaire.ts";
import { artifactTools, type Draft } from "./artifacts.ts";
import { planningPrompts } from "./prompts.ts";

export function deficiencies(state: Pick<Planning, "book" | "proposals">): string[] {
  const { book } = state;
  const issues: string[] = [];
  if (!book.confirmed || state.proposals.length) issues.push("Requirements awaiting owner decision");
  if (book.compatibilityDue) issues.push("Compatibility assessment required");
  for (const choice of book.choices) {
    if (choice.status !== "RESOLVED_BY_OWNER" && choice.status !== "RESOLVED_BY_MODEL") issues.push(`${choice.id}: ${choice.status}`);
  }
  for (const item of [...book.decisions, ...book.files].filter(active)) {
    if (item.status !== "JUSTIFIED") issues.push(`${item.id}: ${item.status}`);
    for (const id of item.requirements) {
      if (!book.requirements.some(r => r.id === id)) issues.push(`${item.id}: missing requirement ${id}`);
    }
  }
  for (const file of book.files.filter(active)) {
    for (const id of file.decisions) {
      if (!book.decisions.some(d => d.id === id && active(d))) issues.push(`${file.id}: missing decision ${id}`);
    }
  }
  return issues;
}

function guide(kind: "decisions" | "files"): Guide<Planning> {
  const architecture = kind === "decisions";
  return {
    current(ctx) {
      const { book } = questionnaire(ctx);
      if (!architecture && book.decisions.some(outstanding)) return;
      const item = book[kind].find(outstanding);
      if (!item) return;
      const linked = architecture ? book.files.filter(f => active(f) && f.decisions.includes(item.id))
        : book.decisions.filter(d => "decisions" in item && item.decisions.includes(d.id));
      const prompt = ctx.prompt(architecture ? "decisions" : "declarations");
      const format = "status: JUSTIFIED | CONSULTATION_REQUIRED | REJECTED; reason: string; crossCheck: string";
      return { id: item.id, instructions: `${prompt}\n${format}\n${detail({ item, linked })}` };
    },
    submit(ctx, current, {status, reason, crossCheck}) {
      const doc = questionnaire(ctx);
      const { book } = doc;
      if (doc.proposals.length) throw new Error("Pending requirement changes");
      if (status !== "JUSTIFIED" && status !== "CONSULTATION_REQUIRED" && status !== "REJECTED") {
        throw new Error("Expected JUSTIFIED, CONSULTATION_REQUIRED or REJECTED");
      }
      if (typeof reason !== "string" || !reason.trim() || typeof crossCheck !== "string" || !crossCheck.trim()) {
        throw new Error("Provide the reason and the two-way crossCheck for this item");
      }
      const item = book[kind].find(r => r.id === current.id)!;
      item.status = status;
      item.reason = reason;
      item.crossCheck = crossCheck;
      if (status === "REJECTED") {
        doc.rejected.push(structuredClone(item));
        if (architecture) doc.invalidate([item.id], []);
      }
      if (architecture) {
        for (const choice of book.choices) {
          if (choice.decision !== item.id || choice.status !== "PROPOSED") continue;
          choice.status = status === "JUSTIFIED" ? "RESOLVED_BY_MODEL" : status === "REJECTED" ? "OPEN" : status;
        }
      }
      ctx.artifacts.save(doc);
    },
  };
}

type PlanningStep = Omit<Step<Draft>, "advancement" | "routes"> & { routes?: boolean };

export function registerPlanningStep(api: Registration, key: string, step: PlanningStep) {
  const common = planningFeatures();
  const notes = artifactTools();
  const { advance } = step;
  api.step<Draft>(ref(key), {
    advancement: "automatic", routes: false, ...common, ...step, routingId: ref(key),
    prompts: { ...notes.prompts, ...step.prompts },
    tools: { ...notes.tools, ...common.tools, ...step.tools },
    actions: { ...common.actions, ...step.actions },
    decision: ctx => common.decision?.(ctx) ?? step.decision?.(ctx),
    advance: advance && (ctx => pending(ctx) ? { message: "Awaiting requirement decision" } : advance(ctx)),
  });
}
export function redirect(ctx: Context<Planning>, id: string, repeat = false) {
  ctx.routeTo!(ref(id), repeat);
  return {};
}
const success = () => ({ success: true });
export function registerExaminations(api: Registration) {
  const add = (name: string, step: PlanningStep) => registerPlanningStep(api, name, step);
  add("discussion", {
    name: "Discussion", guidance: prompt(planningPrompts.discussion),
    description: "Clarify the request with the owner. Once the scope is understood, move on to recording the requirements.",
    advance: success,
  });
  add("requirements", {
    name: "Architectural user requirements", guidance: prompt(planningPrompts.requirements),
    description: "Record the owner's explicit requirements with a quote or document reference for each. At least one requirement is needed for confirmation.",
    advance: ctx => questionnaire(ctx).book.requirements.length ? success() : { message: "Record the owner's requirements" },
  });
  add("confirmation", {
    name: "Confirm requirements", routes: true,
    description: "Show the recorded requirements to the owner. Confirmation saves the agreed scope. Request changes returns to Discussion to clarify and revise the existing requirements.",
    decision(ctx) {
      const { book } = questionnaire(ctx);
      return book.confirmed ? undefined : { title: "Confirm the complete set of requirements", text: detail(book.requirements),
        choices: { confirm: "Confirm requirements", changes: "Request changes" } };
    },
    advance: ctx => questionnaire(ctx).book.confirmed ? success() : { message: "Awaiting owner confirmation" },
    actions: {
      confirm: { label: "Confirm requirements", panelOnly: true, run(ctx) {
        const doc = questionnaire(ctx);
        doc.book.confirmed = true;
        ctx.artifacts.save(doc);
        return success();
      } },
      changes: { label: "Request changes", panelOnly: true, run: ctx => redirect(ctx, "discussion", true) },
    },
  });
  for (const [key, name, description] of [
    ["choices", "Choices", "Identify open questions where different answers would change the result. Record each question and any answers already supplied by the owner."],
    ["architecture", "Architecture", "Propose how to meet the confirmed requirements. Record each mechanism, its trigger, order, effects, necessity and trade-offs for examination."],
    ["files", "Files", "List the files each proposed mechanism would create, modify, rename or delete. Record the change, its purpose and the decisions and requirements it serves."],
  ]) {
    add(key, { name, description, guidance: prompt(planningPrompts[key as keyof typeof planningPrompts]), advance: success });
  }
  add("decisions", {
    description: "Examine each pending decision against the requirements and proposed files. Record a verdict, reason and cross-check for every decision under review.",
    name: "Architectural justification", prompts: prompts({ decisions: planningPrompts.decisions }), guide: guide("decisions"), advance: success,
  });
  add("declarations", {
    description: "Check each proposed file operation against its linked decisions. Record a verdict and justification, returning to architecture if another decision needs review.",
    name: "File justification", routes: true, prompts: prompts({ declarations: planningPrompts.declarations }), guide: guide("files"),
    advance: ctx => questionnaire(ctx).book.decisions.some(outstanding) ? redirect(ctx, "decisions") : success(),
  });
  const issues = (ctx: Context<Planning>) => deficiencies(questionnaire(ctx)).join("\n");
  add("settle", {
    description: "Check the questionnaire for unresolved choices, missing links and outstanding reviews. Proceed to drafting only when the checks pass; otherwise return to consultation.",
    name: "Settlement", routes: true, guidance: prompt(planningPrompts.settle),
    advance: ctx => issues(ctx) ? { message: issues(ctx), success: true } : redirect(ctx, "plan"),
  });
  add("consult", {
    description: "Resolve outstanding questions with the owner, revise the affected records and assess compatibility. Return changed decisions and files for examination.",
    name: "Consultation and revision", routes: true, guidance: prompt(planningPrompts.consult),
    prompts: prompts({ compatibility: planningPrompts.compatibility }),
    advance: ctx => questionnaire(ctx).book.compatibilityDue ? { message: ctx.prompt("compatibility") } : redirect(ctx, "decisions"),
  });
}
