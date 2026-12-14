import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export function frame(theme: Theme, width: number, title: string, lines: string[], hint: string) {
  const border = (text: string) => theme.fg("border", text);
  const inner = Math.max(0, width - 4);
  function row(text: string) {
    const content = truncateToWidth(text, inner);
    return border("│ ") + content + " ".repeat(inner - visibleWidth(content)) + border(" │");
  }
  const bar = "─".repeat(inner + 2);
  return [
    border(`╭${bar}╮`),
    row(theme.fg("accent", `👷 Foreman  ›  ${title}`)),
    border(`├${bar}┤`),
    ...lines.map(row),
    border(`├${bar}┤`),
    row(theme.fg("muted", hint)),
    border(`╰${bar}╯`),
  ].map(line => truncateToWidth(line, width));
}

export const overlay = { overlay: true, overlayOptions: { width: 60, margin: 1 } };

export function confirmTask(ui: ExtensionUIContext, title: string, action: "abandon" | "reopen") {
  const reopen = action === "reopen";
  const heading = reopen ? "Reopen task?" : "Abandon task?";
  const message = reopen
    ? "This task was abandoned. Reopen it and resume from the saved step?"
    : "This will mark the task abandoned and keep its history.";
  const cancel = reopen ? "No" : "Cancel";
  const confirm = reopen ? "Yes, reopen and resume" : "Abandon Task";
  return ui.custom<boolean>((tui, theme, _keys, done) => {
    let selected = false;
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(false);
        if (matchesKey(data, "enter")) return done(selected);
        if (matchesKey(data, "up") || matchesKey(data, "down") || matchesKey(data, "tab")) {
          selected = !selected;
          tui.requestRender();
        }
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const choice = (label: string, focused: boolean, warning = false) => {
          const text = focused ? theme.bold(`  ❯  ${label}`) : `     ${label}`;
          return warning ? theme.fg("warning", text) : focused ? theme.fg("accent", text) : text;
        };
        return frame(theme, width, heading, [
          theme.bold(title),
          ...wrapTextWithAnsi(message, inner).map(line => theme.fg("muted", line)),
          "",
          choice(cancel, !selected),
          choice(confirm, selected, !reopen),
        ], "↑↓ Choose    Enter Select    Esc Cancel");
      },
    };
  }, overlay);
}

export function emptyPopup(ui: ExtensionUIContext, title: string, message: string) {
  return ui.custom<void>((_tui, theme, _keys, done) => ({
    invalidate() {},
    render: width => frame(theme, width, title, ["", theme.fg("dim", message), ""], "Esc  Close"),
    handleInput(data) {
      if (matchesKey(data, "escape")) done();
    },
  }), overlay);
}
