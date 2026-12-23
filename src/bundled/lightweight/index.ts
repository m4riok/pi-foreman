import { prompt, type Package } from "../../api.ts";
import { initialDraft, registerPlan, Scratchpad, type Draft } from "./artifacts.ts";
import { QuestionnaireArtifact } from "./questionnaire.ts";
import { implementationFeatures } from "./implementation.ts";
import { implementationStep } from "./deviations.ts";
import { registerExaminations } from "./examination.ts";
import { ref } from "./ids.ts";
import { planningPrompts } from "./prompts.ts";
import { registerReview, type Reviewed } from "./reviewer.ts";

const planning = ref("planning");
const implementation = ref("implementation");
const review = ref("review");
const type = ref("coding");

const lightweight: Package = {
  id: "lightweight", name: "Lightweight", version: 1,
  schema: {
    create: "DEFINE TABLE lightweight_work SCHEMAFULL; DEFINE FIELD work ON lightweight_work TYPE object FLEXIBLE;",
    migrations: {},
  },
  data: {
    initial: (): Reviewed => ({ ...initialDraft(), baselines: [], deviations: [] }),
    read: "SELECT VALUE work FROM ONLY type::record('lightweight_work', $task);",
    write: "UPSERT type::record('lightweight_work', $task) SET work = $data;",
    delete: "DELETE type::record('lightweight_work', $task);",
  },
  register(api) {
    api.type<Reviewed>(type, { name: "Lightweight", phases: [planning, implementation, review] });
    api.phase<Draft>(planning, {
      name: "Planning",
      guidance: prompt(`Investigate and clarify the owner's request. Follow the instructions of the current step exclusively. Do not anticipate or perform work belonging to other steps. Do not implement until the owner advances to Implementation. ${planningPrompts.delegation}`),
      repeatPrompt: prompt("Revisit the existing deliverables. Inspect them before revising only what has changed. Preserve unaffected IDs and records. Apply owner corrections with the dedicated update and removal tools. Trace actual dependencies, not topical similarity. Address each affected open decision individually. Remove obsolete questions; reaffirm unchanged ones only with a specific reason. Reassess dependent mechanisms, files and deliverables at their steps. Suspend implementation and tell workers to pause until the owner advances again."),
      artifacts: { scratchpad: Scratchpad, questionnaire: QuestionnaireArtifact },
    });
    registerExaminations(api);
    registerPlan(api);
    api.phase(implementation, { name: "Implementation", status: implementationFeatures().status });
    api.step(implementation, implementationStep());
    registerReview(api);
    api.workflow({ id: type, type, name: "Lightweight", steps: [
      ["discussion", "requirements", "open-decisions", "scope-review", "architecture", "files", "decisions", "declarations",
        "proposal-review", "plan", "deliverables-review"].map(ref),
      [implementation], ["free-review", "review-assessment"].map(ref),
    ] });
  },
};
export default lightweight;
