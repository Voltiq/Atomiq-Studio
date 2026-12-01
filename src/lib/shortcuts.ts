// Every keyboard shortcut, for the shortcut sheet (Shift+F1). The keys are handled where they act:
// App.tsx (the window), SqlEditor.tsx (the query editor), DataGrid.tsx (grids), TableData.tsx (tables).

import { MOD } from "./utils";
import { t } from "./i18n";

export interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string }[];
}

const m = (key: string) => `${MOD}+${key}`;

export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: t("Anywhere"),
    items: [
      { keys: [m("P"), m("K")], label: t("Go to a table or view") },
      { keys: [m("Shift+P")], label: t("Find a command") },
      { keys: [m("N")], label: t("New connection") },
      { keys: [m("T")], label: t("New query") },
      { keys: [m("O")], label: t("Open a .sql file") },
      { keys: [m("W")], label: t("Close the tab") },
      { keys: [m("Tab"), m("Shift+Tab")], label: t("Next or previous tab") },
      { keys: [m("B")], label: t("Show or hide the explorer") },
      { keys: [m(",")], label: t("Settings") },
      { keys: ["F1"], label: t("Manual") },
      { keys: ["Shift+F1"], label: t("Keyboard shortcuts") },
    ],
  },
  {
    title: t("Query editor"),
    items: [
      { keys: [m("Enter")], label: t("Run the statement at the cursor, or the selection") },
      { keys: [m("Shift+Enter"), "F5"], label: t("Run everything in the tab") },
      { keys: ["Shift+Alt+F"], label: t("Format the SQL") },
      { keys: [m("S")], label: t("Save to a .sql file") },
      { keys: [m("Shift+S")], label: t("Save as a new .sql file") },
      { keys: [m("Shift+E")], label: t("Explain the statement at the cursor") },
      { keys: [m("Shift+Alt+E")], label: t("Analyze: run it and measure") },
      { keys: [m("H")], label: t("History") },
      { keys: [m("Space")], label: t("Suggestions") },
      { keys: [m("F")], label: t("Find and replace") },
      { keys: [m("/")], label: t("Comment lines in or out") },
      { keys: [m("Z"), m("Y")], label: t("Undo, redo") },
    ],
  },
  {
    title: t("Grid"),
    items: [
      { keys: ["↑", "↓", "←", "→"], label: t("Move between cells") },
      { keys: ["Shift+↑", "Shift+↓"], label: t("Select rows") },
      { keys: ["Page Up", "Page Down"], label: t("Move a screen up or down") },
      { keys: ["Home", "End"], label: t("First or last column") },
      { keys: [m("Home"), m("End")], label: t("First or last cell") },
      { keys: [m("A")], label: t("Select all rows") },
      { keys: [m("C")], label: t("Copy the cell, or the selected rows") },
      { keys: ["Shift+Enter"], label: t("Show the whole value") },
    ],
  },
  {
    title: t("Editing a table"),
    items: [
      { keys: ["F2", "Enter"], label: t("Edit the cell (or just start typing)") },
      { keys: ["Enter", "Tab"], label: t("Keep the edit and move down or right") },
      { keys: ["Esc"], label: t("Drop the edit") },
      { keys: ["Del"], label: t("Mark the selected rows for deletion") },
      { keys: [m("S")], label: t("Commit the staged changes") },
      { keys: ["F5"], label: t("Reload") },
    ],
  },
  {
    title: t("Explorer"),
    items: [
      { keys: ["↓"], label: t("From the filter into the tree") },
      { keys: ["Esc"], label: t("Clear the filter") },
    ],
  },
];
