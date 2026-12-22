import { prompt, prompts, type Context, type Guide, type Registration, type Step } from "../../api.ts";
import { ref } from "./ids.ts";
import { active, detail, examinationTool, fileLinksTo, linkTarget, missingFileLinks, missingLinks, origins, outstanding,
  planningFeatures, proposal, questionnaire, scopeIssues,
  type Planning, type Questionnaire } from "./questionnaire.ts";
import { artifactTools, type Draft } from "./artifacts.ts";
import { planningPrompts } from "./prompts.ts";

function brokenLinks(book: Questionnaire) {
  return book.decisions.flatMap(d =>
    missingLinks(book, d).map(id => `${d.id}: missing link target ${id}. Update or remove the decision.`));
}

function architectureIssues(book: Questionnaire) {
  const issues = brokenLinks(book);
  const covered = new Set(book.decisions.flatMap(d => d.links.map(linkTarget)));
  for (const question of book.openDecisions) {
    if (covered.has(question.id)) covered.add(question.requirement_id);
    else issues.push(`${question.id}: no linked architectural decision`);
  }
  for (const requirement of book.requirements) {
    if (!covered.has(requirement.id)) issues.push(`${requirement.id}: no linked architectural decision`);
  }
  return issues;
}

function brokenFileLinks(book: Questionnaire) {
  return book.files.filter(active).flatMap(file =>
    missingFileLinks(book, file).map(id => `${file.id}: missing decision ${id}. Update or remove the file operation.`));
}

function fileIssues(book: Questionnaire) {
  const issues = brokenFileLinks(book);
  const covered = new Set(book.files.filter(active).flatMap(file => file.links.map(link => link.decision_id)));
  for (const decision of book.decisions) {
    if (!covered.has(decision.id)) issues.push(`${decision.id}: no linked file operation`);
  }
  return issues;
}

export function deficiencies({ book }: Pick<Planning, "book">): string[] {
  const issues = [...scopeIssues(book), ...brokenLinks(book), ...brokenFileLinks(book)];
  if (book.compatibilityDue) issues.push("Compatibility assessment required");
  for (const choice of book.openDecisions) {
    if (choice.status !== "RESOLVED_BY_OWNER" && choice.status !== "RESOLVED_BY_MODEL") issues.push(`${choice.id}: ${choice.status}`);
  }
  for (const item of book.decisions) {
    if (item.status !== "EXAMINED") issues.push(`${item.id}: ${item.status}`);
  }
  for (const item of book.files.filter(active)) {
    if (item.status !== "JUSTIFIED") issues.push(`${item.id}: ${item.status}`);
  }
  return issues;
}

const decisions: Guide<Planning> = {
  current(ctx) {
    const { book } = questionnaire(ctx);
    const item = book.decisions.find(outstanding);
    if (!item) return;
    const files = book.files.filter(file => active(file) && fileLinksTo(file, item.id));
    const shared = book.decisions.filter(other => other !== item && files.some(file => fileLinksTo(file, other.id)));
    const evidence = { item: proposal(item), ...origins(book, item), files: files.map(proposal), shared: shared.map(proposal) };
    return { id: item.id, instructions: `${ctx.prompt("decisions")}\n${detail(evidence)}` };
  },
};

const declarations: Guide<Planning> = {
  current(ctx) {
    const { book } = questionnaire(ctx);
    if (book.decisions.some(outstanding)) return;
    const item = book.files.find(outstanding);
    if (!item) return;
    const linked = book.decisions.filter(d => fileLinksTo(item, d.id));
    const format = "status: JUSTIFIED | CONSULTATION_REQUIRED | REJECTED; reason: string; crossCheck: string";
    return { id: item.id, instructions: `${ctx.prompt("declarations")}\n${format}\n${detail({ item, linked })}` };
  },
  submit(ctx, current, {status, reason, crossCheck}) {
    const doc = questionnaire(ctx);
    const { book } = doc;
    if (status !== "JUSTIFIED" && status !== "CONSULTATION_REQUIRED" && status !== "REJECTED") {
      throw new Error("Expected JUSTIFIED, CONSULTATION_REQUIRED or REJECTED");
    }
    if (typeof reason !== "string" || !reason.trim() || typeof crossCheck !== "string" || !crossCheck.trim()) {
      throw new Error("Provide the reason and the two-way crossCheck for this item");
    }
    const item = book.files.find(r => r.id === current.id)!;
    item.status = status;
    item.reason = reason;
    item.crossCheck = crossCheck;
    if (status === "REJECTED") {
      doc.rejected.push(structuredClone(item));
    }
    ctx.artifacts.save(doc);
  },
};

type PlanningStep = Omit<Step<Draft>, "advancement" | "routes"> & { routes?: boolean };

export function registerPlanningStep(api: Registration, key: string, step: PlanningStep) {
  const common = planningFeatures();
  const notes = artifactTools();
  api.step<Draft>(ref(key), {
    advancement: "automatic", routes: false, ...common, ...step, routingId: ref(key),
    prompts: { ...notes.prompts, ...step.prompts },
    tools: { ...notes.tools, ...common.tools, ...step.tools },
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
    description: "Clarify the request with the owner. Only the owner can finish the discussion and advance.",
    actions: {
      finish: { label: "Finish discussion", run: success },
    },
  });
  add("requirements", {
    name: "Architectural user requirements", guidance: prompt(planningPrompts.requirements),
    description: "Record each explicit owner request separately, with evidence. Preserve ambiguities for Open Decisions.",
    advance: ctx => questionnaire(ctx).book.requirements.length ? success() : { message: "Record the owner's requirements" },
  });
  add("open-decisions", {
    name: "Open Decisions", guidance: prompt(planningPrompts.openDecisions),
    description: "Identify material gaps in specific requirements. Each question must explain what the owner left unspecified.",
    advance(ctx) {
      const issues = scopeIssues(questionnaire(ctx).book);
      return issues.length ? { message: issues.join("\n") } : success();
    },
  });
  add("scope-review", {
    name: "Scope Review", guidance: prompt(planningPrompts.scopeReview),
    description: "Review requirements and open decisions with the owner. Only the owner can finish this discussion.",
    actions: {
      finish: { label: "Finish scope review", run(ctx) {
        const issues = scopeIssues(questionnaire(ctx).book);
        if (issues.length) throw new Error(issues.join("\n"));
        return success();
      } },
    },
  });
  add("architecture", {
    name: "Architecture", guidance: prompt(planningPrompts.architecture),
    description: "Declare each mechanism, how it operates and its effects. Explain its contribution to every linked requirement or Open Decision.",
    advance(ctx) {
      const issues = architectureIssues(questionnaire(ctx).book);
      return issues.length ? { message: issues.join("\n") } : success();
    },
  });
  add("files", {
    name: "Files", guidance: prompt(planningPrompts.files),
    description: "Declare exact file operations and explain each contribution. Every active architectural decision needs a linked file operation.",
    advance(ctx) {
      const issues = fileIssues(questionnaire(ctx).book);
      return issues.length ? { message: issues.join("\n") } : success();
    },
  });
  add("decisions", {
    description: "Examine each mechanism against owner evidence, existing capabilities, alternatives, scope and file operations. Flag concerns for owner review.",
    name: "Architectural justification", prompts: prompts({ decisions: planningPrompts.decisions }), guide: decisions, advance: success,
    tools: { foreman_justify_architectural_decision: examinationTool() },
  });
  add("declarations", {
    description: "Check each proposed file operation against its linked decisions. Record a verdict and justification, returning to architecture if another decision needs review.",
    name: "File justification", routes: true, prompts: prompts({ declarations: planningPrompts.declarations }), guide: declarations,
    advance: ctx => questionnaire(ctx).book.decisions.some(outstanding) ? redirect(ctx, "decisions") : success(),
  });
  const issues = (ctx: Context<Planning>) => deficiencies(questionnaire(ctx)).join("\n");
  add("settle", {
    description: "Check the questionnaire for unresolved choices, missing links and outstanding reviews. Proceed to drafting only when the checks pass; otherwise return to consultation.",
    name: "Settlement", routes: true, guidance: prompt(planningPrompts.settle),
    advance: ctx => issues(ctx) ? { message: issues(ctx), success: true } : redirect(ctx, "plan"),
  });
  add("consult", {
    description: "Resolve questions with the owner, revise affected records and assess compatibility. Only the owner can finish consultation and return to examination.",
    name: "Consultation and revision", routes: true, guidance: prompt(planningPrompts.consult),
    actions: {
      finish: { label: "Finish consultation", run(ctx) {
        if (questionnaire(ctx).book.compatibilityDue) throw new Error("Compatibility assessment required before finishing consultation.");
        return redirect(ctx, "decisions");
      } },
    },
  });
}
