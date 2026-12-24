import type { Conversations, PhaseContext, ToolCall } from "./contracts.ts";
import { ContributorContext, ConversationContext, ExecutionContext, type Destination } from "./context.ts";
import { Position } from "./position.ts";

class Boundary extends ContributorContext implements PhaseContext {
  destination?: Destination;

  routeTo(id: string, repeat = false) { this.destination = { id, repeat }; }
}

/** A workflow transition never invokes its destination. The host persists it first. */
export class WorkflowExecution {
  readonly position: Position;
  destination?: Position;
  message?: string;
  announcement?: string;

  constructor(position: Position) {
    this.position = position;
  }

  async initialize(conversations: Conversations, answer?: string) {
    const { type, task, workflow } = this.position;
    const ctx = new ConversationContext(this.position, type, conversations);
    const question = await type.value.initialization!.run(ctx, answer);
    task.initialized();
    if (question) task.ask(question);
    else this.move(workflow.start());
  }

  async enter(conversations: Conversations) {
    const ctx = this.stepContext(conversations);
    await this.position.step!.value.enter(ctx);
    await this.progress(ctx);
  }

  async resume(conversations: Conversations) {
    const ctx = this.stepContext(conversations);
    await this.position.step!.value.resume(ctx);
    await this.progress(ctx);
  }

  private stepContext(conversations: Conversations) {
    const { step, phase, type } = this.position;
    return new ConversationContext(this.position, step ?? type, conversations, phase?.id, step?.id, step?.value.routes ?? true);
  }

  async owner(conversations: Conversations, name: string, input: Record<string, unknown>) {
    const { task, phase, workflow, navigation, actions, context } = this.position;
    if (task.question) {
      task.requireAnswer(name);
      if (phase) await this.endPhase(name);
      else await this.initialize(conversations, name);
      return;
    }
    if (navigation) {
      if (name === "advance-phase") return this.move(workflow.start(phase!.id));
      if (name === "repeat-phase" && navigation.repeatStep) return this.move([phase!.id, navigation.repeatStep], true);
      throw new Error(navigation.repeatStep ? "Choose Advance or Repeat" : "Choose Advance");
    }
    if (task.waiting) {
      if (name !== "advance-step") throw new Error("Waiting for manual advancement");
      await this.next();
      return;
    }
    const action = actions?.[name];
    if (!action?.available(context)) throw new Error(`Action unavailable: ${name}`);
    const ctx = this.stepContext(conversations);
    this.message = await action.run(ctx, input) ?? undefined;
    await this.progress(ctx);
  }

  async tool({ name, input }: ToolCall) {
    const { phase, step, task, context } = this.position;
    if (!step || task.waiting) throw new Error(`${name} unavailable at this position`);
    const ctx = new ExecutionContext(this.position, step, phase!.id, step.id, step.value.routes);
    if (name === "foreman_advance") {
      if (!step.value.advance) throw new Error("This step requires a contributed action");
      this.message = await step.value.advance(ctx) ?? undefined;
    } else {
      const tool = this.position.tools().get(name);
      if (!tool?.available(context)) throw new Error(`${name} unavailable at ${step.value.name}`);
      this.message = await tool.run(ctx, input) ?? undefined;
    }
    await this.progress(ctx);
  }

  private async progress(ctx: ExecutionContext) {
    const { task, step } = this.position;
    this.position.interaction = ctx.interaction;
    if (ctx.destination) return this.jump(ctx.destination);
    switch (ctx.outcome) {
      case "complete-task": return this.completeTask();
      case "repeat": return this.move(task.position, task.repeating);
      case "wait": task.waitForOwner(); break;
      case "complete":
        if (step?.value.advancement === "manual") task.waitForOwner();
        else await this.next();
        break;
    }
  }

  private async next() {
    const { workflow, task } = this.position;
    const [phase] = task.position;
    const successor = workflow.successor(task.position);
    if (successor) return this.move([phase, successor.id], task.repeating);
    this.position.artifacts.resetTools();
    task.move([phase], task.repeating);
    await this.endPhase();
  }

  private async endPhase(answer?: string) {
    const { phase, workflow, task } = this.position;
    const { id, value } = phase!;
    if (value.end) {
      const ctx = new Boundary(this.position, phase!, id);
      const artifacts = this.position.artifacts.deliverables(id);
      const complete = (await Promise.all(artifacts.map(artifact => artifact.complete()))).every(Boolean);
      const decision = await value.end(ctx, { artifacts, complete, answer });
      if (ctx.destination) return this.jump(ctx.destination);
      if (decision === "complete") return this.completeTask();
      if (decision === "advance") return this.move(workflow.start(id));
      if (decision === "repeat") {
        const first = workflow.getPhase(id).steps[0];
        return this.move([id, first.id], true);
      }
      if (decision) {
        task.ask(decision);
        this.destination = new Position(this.position, workflow);
        return;
      }
    }
    this.move(workflow.nextPhase(id) ? [id] : []);
    const navigation = this.destination!.navigation;
    if (navigation) {
      const repeat = navigation.repeatStep ? ` or repeat ${navigation.phase}` : "";
      this.announcement = `${navigation.phase} is complete. Review the artifacts and discuss them here. Use /foreman to advance to ${navigation.next}${repeat}.`;
    }
  }

  private completeTask() {
    this.position.task.terminate();
    this.transition();
  }

  private jump(destination: Destination) {
    const { workflow, task } = this.position;
    const position = workflow.route(destination.id);
    this.move(position, destination.repeat || (position[0] === task.position[0] && task.repeating));
  }

  private move(position: string[], repeat = false) {
    this.position.task.move(position, repeat);
    this.transition();
  }

  private transition() {
    const { artifacts, workflow, interaction } = this.position;
    artifacts.resetTools();
    this.destination = new Position(this.position, workflow);
    this.destination.interaction = interaction;
  }
}
