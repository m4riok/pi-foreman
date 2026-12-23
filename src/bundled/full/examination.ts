import { prompt, prompts, type Context, type Guide, type Registration, type Step } from "../../api.ts";
import { ref } from "./ids.ts";
import { approvalTool, currentFile, decisionExaminationTool, detail, fileExaminationTool, fileLinksTo, linkTarget, missingFileLinks,
  missingLinks, origins, outstanding, planningFeatures, proposal, questionnaire, scopeIssues, type Planning, type Questionnaire } from "./questionnaire.ts";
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
  return book.files.flatMap(file =>
    missingFileLinks(book, file).map(id => `${file.id}: missing decision ${id}. Update or remove the file operation.`));
}

function fileIssues(book: Questionnaire) {
  const issues = brokenFileLinks(book);
  const covered = new Set(book.files.flatMap(file => file.links.map(link => link.decision_id)));
  for (const decision of book.decisions) {
    if (!covered.has(decision.id)) issues.push(`${decision.id}: no linked file operation`);
  }
  return issues;
}

function reviewIssues(book: Questionnaire) {
  const issues = scopeIssues(book);
  for (const item of [...book.requirements, ...book.openDecisions]) {
    if (item.approval !== "APPROVED") issues.push(`${item.id}: approval ${item.approval}`);
  }
  return issues;
}

export function deficiencies({ book }: Pick<Planning, "book">): string[] {
  const issues = [...reviewIssues(book), ...architectureIssues(book), ...fileIssues(book)];
  for (const choice of book.openDecisions) {
    if (choice.status !== "RESOLVED_BY_OWNER" && choice.status !== "RESOLVED_BY_MODEL") issues.push(`${choice.id}: ${choice.status}`);
  }
  for (const item of [...book.decisions, ...book.files]) {
    if (item.status !== "EXAMINED") issues.push(`${item.id}: ${item.status}`);
    if (item.approval !== "APPROVED") issues.push(`${item.id}: approval ${item.approval}`);
  }
  return issues;
}

const decisions: Guide<Planning> = {
  current(ctx) {
    const { book } = questionnaire(ctx);
    const item = book.decisions.find(outstanding);
    if (!item) return;
    const files = book.files.filter(file => fileLinksTo(file, item.id));
    const shared = book.decisions.filter(other => other !== item && files.some(file => fileLinksTo(file, other.id)));
    const evidence = { item: proposal(item), ...origins(book, [item]), files: files.map(proposal), shared: shared.map(proposal) };
    return { id: item.id, instructions: `${ctx.prompt("decisions")}\n${detail(evidence)}` };
  },
};

const declarations: Guide<Planning> = {
  current(ctx) {
    const { book } = questionnaire(ctx);
    const item = currentFile(book);
    if (!item) return;
    const linked = book.decisions.filter(decision => fileLinksTo(item, decision.id));
    const evidence = { item: proposal(item), decisions: linked, ...origins(book, linked) };
    return { id: item.id, instructions: `${ctx.prompt("declarations")}\n${detail(evidence)}` };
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
export function amend(ctx: Context<Planning>, id: string) {
  ctx.routeTo!(ref(id), true);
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
    tools: { foreman_set_approval: approvalTool() },
    actions: {
      finish: { label: "Finish scope review", run(ctx) {
        const issues = reviewIssues(questionnaire(ctx).book);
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
    name: "Architectural justification", guidance: prompt(planningPrompts.justification),
    prompts: prompts({ decisions: planningPrompts.decisions }), guide: decisions, advance: success,
    tools: { foreman_justify_architectural_decision: decisionExaminationTool() },
  });
  add("declarations", {
    description: "Assess every declared contribution, then examine placement, proportionality, scope and impact on existing functionality. Flag concerns for owner review.",
    name: "File justification", guidance: prompt(planningPrompts.justification),
    prompts: prompts({ declarations: planningPrompts.declarations }), guide: declarations,
    tools: { foreman_justify_file_operation: fileExaminationTool() },
    advance(ctx) {
      const decision = questionnaire(ctx).book.decisions.find(outstanding);
      return decision ? { message: `${decision.id}: architectural examination required before file justification` } : success();
    },
  });
  add("proposal-review", {
    name: "Proposal Review", routes: true, guidance: prompt(planningPrompts.proposalReview),
    description: "Report the proposal and outstanding concerns. Review and approve individual records with the owner before drafting.",
    tools: {
      foreman_set_approval: approvalTool(),
      foreman_justify_architectural_decision: decisionExaminationTool(),
      foreman_justify_file_operation: fileExaminationTool(),
    },
    actions: {
      advance: { label: "Advance", announceMessage: true, run(ctx) {
        const issues = deficiencies(questionnaire(ctx));
        if (!issues.length) return success();
        return { message: `FOREMAN — Cannot advance\n\n${issues.join("\n")}\n\nResolve the outstanding issues or select Amend.` };
      } },
      amend: { label: "Amend", run: ctx => amend(ctx, "requirements") },
    },
  });
}
