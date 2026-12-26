import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, type Component, type OverlayOptions, type TUI } from "@earendil-works/pi-tui";
import { Display } from "./display.ts";

/** Pi supplies the terminal, theme and completion callback when the component mounts. */
export abstract class Screen<Result> implements Component {
  protected tui!: TUI;
  protected display!: Display;
  protected done!: (result: Result) => void;
  protected get theme() { return this.display.theme; }
  protected get rows() { return this.tui.terminal.rows; }
  protected get overlayOptions(): OverlayOptions | undefined { return undefined; }

  show(ui: ExtensionUIContext) {
    const overlayOptions = this.overlayOptions;
    return ui.custom<Result>((tui, theme, _keys, done) => {
      this.tui = tui;
      this.display = new Display(theme);
      this.done = done;
      this.mount();
      return this;
    }, overlayOptions ? { overlay: true, overlayOptions } : undefined);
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
  protected get overlayWidth() { return 60; }
  protected override get overlayOptions(): OverlayOptions { return { width: this.overlayWidth, margin: 1 }; }
  protected get sideBorders() { return true; }
  protected abstract get title(): string;
  protected abstract get hint(): string;
  protected abstract body(width: number): string[];

  render(width: number) {
    const sides = this.sideBorders;
    const lines = this.body(sides ? Math.max(1, width - 4) : width);
    return this.display.box(width, this.title, lines, this.hint, sides);
  }
}
