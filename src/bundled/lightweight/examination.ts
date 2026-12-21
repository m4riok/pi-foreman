import { prompt, prompts, type Context, type Guide, type Registration, type Step } from "../../api.ts";
import { ref } from "./ids.ts";
import { active, detail, linkTarget, missingLinks, outstanding, planningFeatures, questionnaire, scopeIssues,
  type Planning, type Questionnaire } from "./questionnaire.ts";
import { artifactTools, type Draft } from "./artifacts.ts";
import { planningPrompts } from "./prompts.ts";

function brokenLinks(book: Questionnaire) {
  return book.decisions.filter(active).flatMap(d =>
    missingLinks(book, d).map(id => `${d.id}: missing link target ${id}. Update or remove the decision.`));
}

function architectureIssues(book: Questionnaire) {
  const issues = brokenLinks(book);
  const covered = new Set(book.decisions.filter(active).flatMap(d => d.links.map(linkTarget)));
  for (const question of book.openDecisions) {
    if (covered.has(question.id)) covered.add(question.requirement_id);
    else issues.push(`${question.id}: no linked architectural decision`);
  }
  for (const requirement of book.requirements) {
    if (!covered.has(requirement.id)) issues.push(`${requirement.id}: no linked architectural decision`);
  }
  return issues;
}

export function deficiencies({ book }: Pick<Planning, "book">): string[] {
  const issues = [...scopeIssues(book), ...brokenLinks(book)];
  if (book.compatibilityDue) issues.push("Compatibility assessment required");
  for (const choice of book.openDecisions) {
    if (choice.status !== "RESOLVED_BY_OWNER" && choice.status !== "RESOLVED_BY_MODEL") issues.push(`${choice.id}: ${choice.status}`);
  }
  for (const item of [...book.decisions, ...book.files].filter(active)) {
    if (item.status !== "JUSTIFIED") issues.push(`${item.id}: ${item.status}`);
  }
  for (const file of book.files.filter(active)) {
    for (const id of file.requirements) {
      if (!book.requirements.some(r => r.id === id)) issues.push(`${file.id}: missing requirement ${id}`);
    }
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
        for (const choice of book.openDecisions) {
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
    description: "List the files each proposed mechanism would create, modify, rename or delete. Record the change, its purpose and the decisions and requirements it serves.",
    advance: success,
  });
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
