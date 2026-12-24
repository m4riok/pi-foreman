import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, type Component, type TUI } from "@earendil-works/pi-tui";
import { Display } from "./display.ts";

/** Pi supplies the terminal, theme and completion callback when the component mounts. */
export abstract class Screen<Result> implements Component {
  protected tui!: TUI;
  protected display!: Display;
  protected done!: (result: Result) => void;
  protected get theme() { return this.display.theme; }
  protected get rows() { return this.tui.terminal.rows; }
  protected get overlayWidth(): number | undefined { return undefined; }

  show(ui: ExtensionUIContext) {
    const width = this.overlayWidth;
    return ui.custom<Result>((tui, theme, _keys, done) => {
      this.tui = tui;
      this.display = new Display(theme);
      this.done = done;
      this.mount();
      return this;
    }, width ? { overlay: true, overlayOptions: { width, margin: 1 } } : undefined);
  }

  protected mount() {}
  invalidate() {}
  abstract render(width: number): string[];
  protected abstract input(data: string): void;

  handleInput(data: string) {
    this.input(data);
    this.tui.requestRender();
  }

  protected direction(data: string) {
    if (matchesKey(data, "up")) return -1;
    return matchesKey(data, "down") ? 1 : 0;
  }

  protected page(data: string) {
    if (matchesKey(data, "pageUp")) return -1;
    return matchesKey(data, "pageDown") ? 1 : 0;
  }
}

export abstract class Popup<Result> extends Screen<Result> {
  protected override get overlayWidth() { return 60; }
  protected abstract get title(): string;
  protected abstract get hint(): string;
  protected abstract body(width: number): string[];

  render(width: number) {
    const lines = this.body(Math.max(1, width - 4));
    return this.display.box(width, this.title, lines, this.hint);
  }
}
