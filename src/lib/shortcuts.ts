// Every keyboard shortcut, for the shortcut sheet (Shift+F1). The keys are handled where they act:
// App.tsx (the window), SqlEditor.tsx (the query editor), DataGrid.tsx (grids), TableData.tsx (tables).

import { MOD } from "./utils";

export interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string }[];
}

const m = (key: string) => `${MOD}+${key}`;

export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: "Anywhere",
    items: [
      { keys: [m("P"), m("K")], label: "Go to a table or view" },
      { keys: [m("Shift+P")], label: "Find a command" },
      { keys: [m("N")], label: "New connection" },
      { keys: [m("T")], label: "New query" },
      { keys: [m("O")], label: "Open a .sql file" },
      { keys: [m("W")], label: "Close the tab" },
      { keys: [m("Tab"), m("Shift+Tab")], label: "Next or previous tab" },
      { keys: [m("B")], label: "Show or hide the explorer" },
      { keys: [m(",")], label: "Settings" },
      { keys: ["F1"], label: "Manual" },
      { keys: ["Shift+F1"], label: "Keyboard shortcuts" },
    ],
  },
  {
    title: "Query editor",
    items: [
      { keys: [m("Enter")], label: "Run the statement at the cursor, or the selection" },
      { keys: [m("Shift+Enter"), "F5"], label: "Run everything in the tab" },
      { keys: ["Shift+Alt+F"], label: "Format the SQL" },
      { keys: [m("S")], label: "Save to a .sql file" },
      { keys: [m("Shift+S")], label: "Save as a new .sql file" },
      { keys: [m("Shift+E")], label: "Explain the statement at the cursor" },
      { keys: [m("Shift+Alt+E")], label: "Analyze: run it and measure" },
      { keys: [m("H")], label: "History" },
      { keys: [m("Space")], label: "Suggestions" },
      { keys: [m("F")], label: "Find and replace" },
      { keys: [m("/")], label: "Comment lines in or out" },
      { keys: [m("Z"), m("Y")], label: "Undo, redo" },
    ],
  },
  {
    title: "Grid",
    items: [
      { keys: ["↑", "↓", "←", "→"], label: "Move between cells" },
      { keys: ["Shift+↑", "Shift+↓"], label: "Select rows" },
      { keys: ["Page Up", "Page Down"], label: "Move a screen up or down" },
      { keys: ["Home", "End"], label: "First or last column" },
      { keys: [m("Home"), m("End")], label: "First or last cell" },
      { keys: [m("A")], label: "Select all rows" },
      { keys: [m("C")], label: "Copy the cell, or the selected rows" },
      { keys: ["Shift+Enter"], label: "Show the whole value" },
    ],
  },
  {
    title: "Editing a table",
    items: [
      { keys: ["F2", "Enter"], label: "Edit the cell (or just start typing)" },
      { keys: ["Enter", "Tab"], label: "Keep the edit and move down or right" },
      { keys: ["Esc"], label: "Drop the edit" },
      { keys: ["Del"], label: "Mark the selected rows for deletion" },
      { keys: [m("S")], label: "Commit the staged changes" },
      { keys: ["F5"], label: "Reload" },
    ],
  },
  {
    title: "Explorer",
    items: [
      { keys: ["↓"], label: "From the filter into the tree" },
      { keys: ["Esc"], label: "Clear the filter" },
    ],
  },
];
