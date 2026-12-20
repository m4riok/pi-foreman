import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const inline = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");

export function descriptionPreview(description: string, width: number) {
  const [first = "", second = "", third = "", overflow] = wrapTextWithAnsi(inline(description), width);
  return [first, second, overflow === undefined ? third : truncateToWidth(third + "…", width, "…")];
}

export function listTheme(theme: Theme) {
  const muted = (s: string) => theme.fg("muted", s);
  return { selectedPrefix: muted, selectedText: (s: string) => theme.bold(s), description: muted,
    scrollInfo: (s: string) => theme.fg("dim", s), noMatch: muted };
}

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

export function commandRow(theme: Theme, label: string, enabled: boolean, focused: boolean, warning = false) {
  if (!enabled) return theme.style(`  ✕  ${label}`, { fg: "borderMuted", dim: true });
  const text = `${focused ? "  ❯" : "   "}  ${label}`;
  if (focused) return theme.bold(theme.fg(warning ? "warning" : "accent", text));
  return warning ? theme.fg("warning", text) : text;
}

interface Confirmation {
  heading: string;
  message: string;
  cancel: string;
  confirm: string;
  warning: boolean;
}

const confirmations = {
  abandon: {
    heading: "Abandon task?", message: "This will mark the task abandoned and keep its history.",
    cancel: "Cancel", confirm: "Abandon Task", warning: true,
  },
  reopen: {
    heading: "Reopen task?", message: "This task was abandoned. Reopen it and resume from the saved step?",
    cancel: "No", confirm: "Yes, reopen and resume", warning: false,
  },
  delete: {
    heading: "Delete task?", message: "This permanently deletes the task, its artifacts, history and links. This cannot be undone.",
    cancel: "Cancel", confirm: "Delete Task", warning: true,
  },
};

export function confirmTask(ui: ExtensionUIContext, title: string, action: keyof typeof confirmations) {
  return confirmPopup(ui, title, confirmations[action]);
}

export function confirmPopup(ui: ExtensionUIContext, title: string,
  { heading, message, cancel, confirm, warning }: Confirmation) {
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
          choice(confirm, selected, warning),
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
