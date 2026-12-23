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
      guidance: prompt(`Follow the instructions of the current step exclusively. Do not anticipate or perform work belonging to other steps. Do not implement until the owner advances to Implementation. ${planningPrompts.delegation}`),
      repeatPrompt: prompt("This is an amendment, not a fresh start. Revisit only the records or deliverables assigned to this step. Inspect them before revising anything. If this step calls for revisions, use its dedicated tools and trace actual dependencies. Preserve unaffected IDs and records. Keep implementation paused and tell any implementation workers to pause until the owner advances to Implementation."),
      artifacts: { scratchpad: Scratchpad, questionnaire: QuestionnaireArtifact },
    });
    registerExaminations(api);
    registerPlan(api);
    api.phase(implementation, {
      name: "Implementation", status: implementationFeatures().status,
      repeatPrompt: prompt("Reassess the existing implementation against the approved plan. Keep work that already meets its criteria. Do not revise Planning deliverables."),
    });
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
