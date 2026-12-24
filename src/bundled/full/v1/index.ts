import { TaskType, type Package, type Registration } from "../../../api.ts";
import { Coding } from "./identity.ts";
import { Planning, ImplementationPhase, ForemanReview } from "./phases/coding.ts";
import { Discussion, Requirements, OpenDecisions, ScopeReview, Architecture, Files, ProposalReview } from "./steps/planning.ts";
import { ArchitecturalJustification, FileJustification } from "./steps/justification.ts";
import { ProductRequirements, DraftPlan, DeliverablesReview } from "./steps/deliverables.ts";
import { Implementation, type Work } from "./steps/implementation.ts";
import { FreeReview, SequentialReview, TargetedReview, ReviewAssessment } from "./steps/review.ts";

class CodingTask extends TaskType<Work> {
  readonly name = Coding.name;
  readonly phases = [Coding.planning, Coding.implementation, Coding.review];
}

class Full implements Package {
  readonly id = Coding.id;
  readonly name = Coding.name;
  readonly version = Coding.version;
  private readonly table = this.id + "_work";

  readonly schema = {
    create: `DEFINE TABLE ${this.table} SCHEMAFULL;
      DEFINE FIELD work ON ${this.table} TYPE object FLEXIBLE;
      DEFINE TABLE documents SCHEMALESS;`,
    migrations: {},
  };
  readonly data = {
    initial(): Work { return { baselines: [] }; },
    read: `SELECT VALUE work FROM ONLY type::record('${this.table}', $task);`,
    write: `UPSERT type::record('${this.table}', $task) SET work = $data;`,
    delete: `DELETE type::record('${this.table}', $task); DELETE documents WHERE id[0] = $task;`,
  };

  register(api: Registration) {
    const { type, ref, planning, implementation, review } = Coding;
    api.type(type, CodingTask);
    api.phase(planning, Planning);
    api.phase(implementation, ImplementationPhase);
    api.phase(review, ForemanReview);

    api.step(ref("discussion"), Discussion);
    api.step(ref("requirements"), Requirements);
    api.step(ref("open-decisions"), OpenDecisions);
    api.step(ref("scope-review"), ScopeReview);
    api.step(ref("architecture"), Architecture);
    api.step(ref("files"), Files);
    api.step(ref("decisions"), ArchitecturalJustification);
    api.step(ref("declarations"), FileJustification);
    api.step(ref("proposal-review"), ProposalReview);
    api.step(ref("prd"), ProductRequirements);
    api.step(ref("plan"), DraftPlan);
    api.step(ref("deliverables-review"), DeliverablesReview);
    api.step(implementation, Implementation);
    api.step(ref("free-review"), FreeReview);
    api.step(ref("sequential-review"), SequentialReview);
    api.step(ref("targeted-review"), TargetedReview);
    api.step(ref("review-assessment"), ReviewAssessment);

    api.workflow({
      name: this.name, type, id: type,
      steps: [
        ["discussion", "requirements", "open-decisions", "scope-review", "architecture", "files",
          "decisions", "declarations", "proposal-review", "prd", "plan", "deliverables-review"].map(ref),
        [implementation],
        ["sequential-review", "targeted-review", "review-assessment"].map(ref),
      ],
    });
  }
}

export default new Full();
