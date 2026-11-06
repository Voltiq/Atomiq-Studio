import { useEffect, useRef } from "react";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { MSSQL, MariaSQL, MySQL, PostgreSQL, SQLite, sql, type SQLConfig } from "@codemirror/lang-sql";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
  rectangularSelection,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Dialect } from "../lib/dialects";

const DIALECTS = { MySQL, MariaSQL, PostgreSQL, SQLite, MSSQL };

/** Colours come from CSS variables, so both themes just work. */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--syntax-keyword)" },
  { tag: [t.string, t.special(t.string)], color: "var(--syntax-string)" },
  { tag: [t.number, t.bool, t.null], color: "var(--syntax-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syntax-comment)", fontStyle: "italic" },
  { tag: [t.typeName, t.standard(t.name)], color: "var(--syntax-type)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--syntax-function)" },
  { tag: t.special(t.name), color: "var(--syntax-quoted)" },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: "var(--syntax-punctuation)" },
  { tag: t.invalid, color: "var(--text-danger)" },
]);

const theme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--text)",
    backgroundColor: "var(--surface)",
    fontSize: "var(--editor-font-size, 13px)",
  },
  ".cm-scroller": { fontFamily: "var(--font-code)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--text)", padding: "8px 0" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--bg-selected-pressed) !important",
  },
  ".cm-selectionBackground": { backgroundColor: "var(--bg-neutral-hovered) !important" },
  ".cm-activeLine": { backgroundColor: "var(--bg-neutral-subtle-hovered)" },
  ".cm-gutters": {
    backgroundColor: "var(--surface)",
    color: "var(--text-subtlest)",
    border: "none",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "40px" },
  ".cm-selectionMatch": { backgroundColor: "var(--bg-neutral-hovered)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--bg-neutral-hovered)", outline: "1px solid var(--border-bold)" },
  ".cm-placeholder": { color: "var(--text-subtlest)" },
  ".cm-tooltip": {
    border: "none",
    borderRadius: "var(--radius-large)",
    backgroundColor: "var(--surface-overlay)",
    boxShadow: "var(--shadow-overlay)",
    overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-code)", maxHeight: "18rem" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "3px 10px", lineHeight: "1.5" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--bg-selected)",
    color: "var(--text-selected)",
  },
  ".cm-completionDetail": { color: "var(--text-subtlest)", fontStyle: "normal", marginLeft: "8px" },
  ".cm-completionIcon": { opacity: "0.7" },
  ".cm-panels": { backgroundColor: "var(--surface-sunken)", color: "var(--text)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-search": { fontFamily: "var(--font-body)", fontSize: "var(--font-size-small)" },
  ".cm-search input, .cm-search button": { fontFamily: "var(--font-body)" },
  ".cm-textfield": {
    backgroundColor: "var(--bg-input)",
    border: "1px solid var(--border-input)",
    borderRadius: "var(--radius-small)",
    color: "var(--text)",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "transparent",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-small)",
    color: "var(--text-subtle)",
  },
  ".cm-searchMatch": { backgroundColor: "var(--bg-warning)", outline: "1px solid var(--border-warning-subtle)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--bg-selected-hovered)" },
  ".cm-error-mark": { backgroundColor: "var(--bg-danger)", textDecoration: "underline wavy var(--border-danger)" },
});

/** Read-only editors show SQL to read, so long lines wrap. */
function readOnlyExtensions(readOnly: boolean): Extension {
  return readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping] : [];
}

export interface EditorApi {
  view: EditorView;
  getText: () => string;
  /** The selected text, or "" when nothing is selected. */
  getSelection: () => { text: string; from: number; to: number };
  getCursor: () => number;
  select: (from: number, to: number) => void;
  replaceAll: (text: string) => void;
  insert: (text: string) => void;
  focus: () => void;
}

interface Props {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  dialect: Dialect;
  /** Tables and their columns, for autocomplete. */
  schema?: Record<string, string[]>;
  defaultSchema?: string;
  uppercaseKeywords?: boolean;
  placeholder?: string;
  onRun?: (mode: "current" | "all") => void;
  onFormat?: () => void;
  onSave?: () => void;
  onReady?: (api: EditorApi) => void;
  lineNumbers?: boolean;
  className?: string;
}

function language(dialect: Dialect, schema: Record<string, string[]> | undefined, defaultSchema: string | undefined, upper: boolean): Extension {
  const config: SQLConfig = {
    dialect: DIALECTS[dialect.editorDialect],
    upperCaseKeywords: upper,
    schema: schema ?? {},
    defaultSchema,
  };
  return sql(config);
}

export function SqlEditor({
  value,
  onChange,
  readOnly,
  dialect,
  schema,
  defaultSchema,
  uppercaseKeywords = true,
  placeholder,
  onRun,
  onFormat,
  onSave,
  onReady,
  lineNumbers: showLines = true,
  className,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langSlot = useRef(new Compartment());
  const readOnlySlot = useRef(new Compartment());
  const handlers = useRef({ onChange, onRun, onFormat, onSave });
  handlers.current = { onChange, onRun, onFormat, onSave };

  useEffect(() => {
    if (!host.current) return;
    const runKeys = keymap.of([
      { key: "Mod-Enter", run: () => (handlers.current.onRun?.("current"), true) },
      { key: "Shift-Mod-Enter", run: () => (handlers.current.onRun?.("all"), true) },
      { key: "F5", run: () => (handlers.current.onRun?.("all"), true) },
      { key: "Shift-Alt-f", run: () => (handlers.current.onFormat?.(), true) },
      { key: "Mod-s", run: () => (handlers.current.onSave?.(), !!handlers.current.onSave) },
    ]);
    const state = EditorState.create({
      doc: value,
      extensions: [
        runKeys,
        showLines ? [lineNumbers(), highlightActiveLineGutter()] : [],
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(highlight),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ icons: false }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
        placeholder ? placeholderExt(placeholder) : [],
        langSlot.current.of(language(dialect, schema, defaultSchema, uppercaseKeywords)),
        readOnlySlot.current.of(readOnlyExtensions(!!readOnly)),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) handlers.current.onChange?.(u.state.doc.toString());
        }),
        theme,
      ],
    });
    const view = new EditorView({ state, parent: host.current });
    viewRef.current = view;
    onReady?.({
      view,
      getText: () => view.state.doc.toString(),
      getSelection: () => {
        const r = view.state.selection.main;
        return { text: view.state.sliceDoc(r.from, r.to), from: r.from, to: r.to };
      },
      getCursor: () => view.state.selection.main.head,
      select: (from, to) => {
        const len = view.state.doc.length;
        view.dispatch({
          selection: EditorSelection.single(Math.min(from, len), Math.min(to, len)),
          scrollIntoView: true,
        });
        view.focus();
      },
      replaceAll: (text) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }),
      insert: (text) => {
        view.dispatch(view.state.replaceSelection(text));
        view.focus();
      },
      focus: () => view.focus(),
    });
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once; later prop changes go through compartments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: langSlot.current.reconfigure(language(dialect, schema, defaultSchema, uppercaseKeywords)),
    });
  }, [dialect, schema, defaultSchema, uppercaseKeywords]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlySlot.current.reconfigure(readOnlyExtensions(!!readOnly)),
    });
  }, [readOnly]);

  // Outside changes to the text (e.g. opening a file) replace the document.
  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  return <div ref={host} className={className ?? "sql-editor"} />;
}
