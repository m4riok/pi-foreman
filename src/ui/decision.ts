import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Position } from "../engine/position.ts";
import type { Participation } from "../pi/session.ts";
import { Screen } from "./screen.ts";
import { TextPage, Viewport } from "./scroll.ts";

export class DecisionPanel extends Screen<string | undefined> {
  private readonly sections: { title: string; view: Viewport }[] = [];
  private readonly buttons: [string, string][];
  private section = 0;
  private selected = 0;

  constructor(position: Position) {
    super();
    const { task, workflow, decision } = position;
    if (decision) this.add(decision.title, decision.text);
    this.add("Task", [task.title, task.description, workflow.name].join("\n"));
    this.buttons = Object.entries(decision?.choices ?? {});
  }

  async ask(session: Participation, ctx: ExtensionContext) {
    const answer = await this.show(ctx.ui);
    if (answer !== undefined) await session.owner(ctx, answer);
  }

  private add(title: string, content: string) {
    this.sections.push({ title, view: new Viewport(new TextPage(content)) });
  }

  private get current() { return this.sections[this.section]; }
  override invalidate() { this.current.view.invalidate(); }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (this.buttons.length) {
      if (matchesKey(data, "enter")) return this.done(this.buttons[this.selected][0]);
      if (matchesKey(data, "tab")) this.selected = (this.selected + 1) % this.buttons.length;
    }
    const offset = matchesKey(data, "left") ? -1 : matchesKey(data, "right") ? 1 : 0;
    if (offset) {
      this.section = (this.section + offset + this.sections.length) % this.sections.length;
      this.current.view.reset();
    } else this.current.view.move(this.direction(data), this.page(data));
  }

  render(width: number) {
    const { title, view } = this.current;
    const actions = this.buttons.map(([, label], index) => index === this.selected ? this.display.accent("[" + label + "]") : label);
    const footer = actions.length ? wrapTextWithAnsi(actions.join("   "), width) : [];
    const decide = actions.length ? "Tab / Enter decide   " : "";
    footer.push(truncateToWidth("← → sections   ↑ ↓ scroll   " + decide + "Esc close", width));
    const lines = view.layout(this.tui, width, Math.max(1, this.rows - 6 - footer.length));
    const heading = `${this.section + 1}/${this.sections.length}  ${title}   ${view.top + 1}/${view.length}`;
    return [this.display.accent(truncateToWidth(heading, width)), ...lines, ...footer];
  }
}
