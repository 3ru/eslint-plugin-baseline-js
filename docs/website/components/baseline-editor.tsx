"use client";

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { bracketMatching, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, type Range, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  keymap,
  lineNumbers,
  WidgetType,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import {
  ArrowRight,
  ChevronDown,
  CircleCheck,
  CircleX,
  LockKeyhole,
  Play,
  RotateCcw,
  Terminal,
} from "lucide-react";
import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";
import { BrowserCompatibility } from "@/components/browser-compatibility";
import { ToolLogo } from "@/components/tool-logo";
import {
  type BaselineTarget,
  DEFAULT_BASELINE_YEAR,
  type EditorDiagnostic,
  isBaselineYear,
  type LintDiagnostic,
  MAX_BASELINE_YEAR,
  MAX_SOURCE_BYTES,
  MIN_BASELINE_YEAR,
  type PlaygroundExample,
  type PlaygroundStatus,
  presentDiagnostic,
} from "@/lib/editor-lint";
import type { PlaygroundRun, RunLint } from "@/lib/playground-browser";
import styles from "./baseline-editor.module.css";

type Policy = "widely" | "newly" | "year";
type Analysis =
  | { kind: "ready" }
  | { kind: "checking" }
  | { kind: "complete"; messages: readonly EditorDiagnostic[]; versions: PlaygroundRun["versions"] }
  | { kind: "unavailable"; message: string; retryable?: boolean };

const policies = [
  { id: "widely", label: "Widely available" },
  { id: "newly", label: "Newly available" },
  { id: "year", label: "Year" },
] satisfies readonly { id: Policy; label: string }[];

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--editor-keyword)" },
  {
    tag: [tags.string, tags.special(tags.string)],
    color: "var(--editor-string)",
  },
  { tag: tags.function(tags.propertyName), color: "var(--editor-function)" },
  { tag: tags.number, color: "var(--editor-number)" },
  { tag: tags.comment, color: "var(--editor-muted)" },
  { tag: [tags.operator, tags.punctuation], color: "var(--editor-text)" },
  {
    tag: [tags.variableName, tags.propertyName, tags.function(tags.variableName)],
    color: "var(--editor-text)",
  },
]);

const setDiagnostics = StateEffect.define<readonly EditorDiagnostic[]>();

class DiagnosticWidget extends WidgetType {
  constructor(readonly diagnostic: EditorDiagnostic) {
    super();
  }

  eq(other: DiagnosticWidget) {
    return (
      other.diagnostic.explanation === this.diagnostic.explanation &&
      other.diagnostic.label === this.diagnostic.label &&
      other.diagnostic.kind === this.diagnostic.kind
    );
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = `cm-baseline-lens cm-baseline-${this.diagnostic.kind}`;
    element.textContent = this.diagnostic.label;
    element.title = this.diagnostic.explanation;
    element.setAttribute("aria-hidden", "true");
    return element;
  }

  ignoreEvent() {
    return true;
  }
}

function offsetAt(doc: EditorState["doc"], lineNumber: number, column: number) {
  const line = doc.line(Math.min(Math.max(lineNumber, 1), doc.lines));
  return Math.min(line.from + Math.max(0, column - 1), line.to);
}

function buildDecorations(doc: EditorState["doc"], messages: readonly EditorDiagnostic[]) {
  const ranges: Range<Decoration>[] = [];
  const markedLines = new Set<number>();
  const sorted = [...messages].sort(
    (a, b) =>
      a.line - b.line ||
      Number(b.kind === "syntax") - Number(a.kind === "syntax") ||
      a.column - b.column,
  );

  for (const message of sorted) {
    const line = doc.line(Math.min(message.line, doc.lines));
    if (!markedLines.has(line.number)) {
      markedLines.add(line.number);
      ranges.push(
        Decoration.line({
          class: `cm-baseline-line cm-baseline-${message.kind}`,
        }).range(line.from),
      );
    }
    const from = offsetAt(doc, message.line, message.column);
    const end =
      message.endLine !== null && message.endColumn !== null
        ? offsetAt(doc, message.endLine, message.endColumn)
        : from + 1;
    const to = Math.min(doc.length, Math.max(from, end));
    if (to > from) {
      ranges.push(
        Decoration.mark({
          class: `cm-baseline-underline cm-baseline-${message.kind}`,
        }).range(from, to),
      );
    }
    ranges.push(
      Decoration.widget({
        widget: new DiagnosticWidget(message),
        block: false,
        side: 1,
      }).range(line.to),
    );
  }
  return Decoration.set(ranges, true);
}

const diagnosticField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = transaction.docChanged ? Decoration.none : decorations;
    for (const effect of transaction.effects) {
      if (effect.is(setDiagnostics)) next = buildDecorations(transaction.state.doc, effect.value);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function BaselineEditor({
  examples,
  runLint,
}: {
  examples: readonly PlaygroundExample[];
  runLint: RunLint;
}) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const initialExamples = useRef(examples);
  const [selectedId, setSelectedId] = useState(examples[0]?.id ?? "");
  const activeFileRef = useRef(selectedId);
  const fileStatesRef = useRef(new Map<PlaygroundExample["id"], EditorState>());
  const [policy, setPolicy] = useState<Policy>("widely");
  const [yearText, setYearText] = useState(String(DEFAULT_BASELINE_YEAR));
  const [code, setCode] = useState(examples[0]?.code ?? "");
  const [analysis, setAnalysis] = useState<Analysis>({ kind: "ready" });
  const [runCount, setRunCount] = useState(0);
  const [editorReady, setEditorReady] = useState(false);

  const example = examples.find((item) => item.id === selectedId);
  const alternative = example?.alternative;
  const year = Number(yearText);
  const available: BaselineTarget | null =
    policy === "year" ? (isBaselineYear(year) ? year : null) : policy;
  const targetName =
    policy === "year"
      ? `Baseline ${yearText}`
      : `${policy === "widely" ? "Widely" : "Newly"} available`;
  const messages = analysis.kind === "complete" ? analysis.messages : [];
  const syntaxCount = messages.filter((message) => message.kind === "syntax").length;
  const baselineCount = messages.length - syntaxCount;
  const canTryAlternative = alternative != null && code === example?.code && baselineCount > 0;
  const canReset = example != null && code !== example.code;
  const replacement = alternative?.compatibility;
  const alternativeFitsTarget =
    replacement != null &&
    (typeof available === "number"
      ? replacement.baselineYear !== null && available >= replacement.baselineYear
      : replacement.status === "widely" ||
        (available === "newly" && replacement.status === "newly"));
  const status: PlaygroundStatus =
    analysis.kind === "complete" ? (messages.length ? "issues" : "clean") : analysis.kind;
  const cleanMessage =
    example?.id === "url-parse" && code === alternative?.code
      ? "Shoppers on Safari 17.6 can now open this checkout link."
      : "No problems detected.";
  const verdict =
    analysis.kind === "ready"
      ? "Edit the code to check browser support."
      : analysis.kind === "checking"
        ? "Checking in your browser…"
        : analysis.kind === "unavailable"
          ? analysis.message
          : syntaxCount
            ? `${syntaxCount} syntax ${syntaxCount === 1 ? "error" : "errors"}. Fix ${syntaxCount === 1 ? "it" : "them"} to check browser support.`
            : baselineCount
              ? `${baselineCount} browser support ${baselineCount === 1 ? "issue" : "issues"} found.`
              : `No browser support issues found for ${targetName}.`;

  useEffect(() => {
    const panel = panelRef.current;
    const parent = hostRef.current;
    if (!panel || !parent) return;
    const extensions = [
      lineNumbers(),
      history(),
      drawSelection(),
      bracketMatching(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      syntaxHighlighting(highlight),
      diagnosticField,
      EditorView.lineWrapping,
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || update.startState.doc.eq(update.state.doc)) return;
        requestRef.current?.abort();
        setAnalysis({ kind: "checking" });
        setCode(update.state.doc.toString());
        setRunCount((count) => count + 1);
      }),
    ];
    const fileStates = new Map(
      initialExamples.current.map(
        ({ id: fileId, code, language }) =>
          [
            fileId,
            EditorState.create({
              doc: code,
              extensions: [
                extensions,
                javascript({ typescript: language === "ts" }),
                EditorView.contentAttributes.of({
                  "aria-label": `${language === "ts" ? "TypeScript" : "JavaScript"} source`,
                  "aria-describedby": `${id}-privacy ${id}-verdict`,
                  spellcheck: "false",
                  autocorrect: "off",
                  autocapitalize: "off",
                }),
              ],
            }),
          ] as const,
      ),
    );
    fileStatesRef.current = fileStates;
    const view = new EditorView({
      parent,
      state: fileStates.get(activeFileRef.current) ?? EditorState.create({ extensions }),
    });
    viewRef.current = view;
    setEditorReady(true);
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        setRunCount((count) => count || 1);
      },
      { rootMargin: "160px" },
    );
    observer.observe(panel);
    return () => {
      observer.disconnect();
      requestRef.current?.abort();
      viewRef.current = null;
      view.destroy();
      fileStatesRef.current.clear();
    };
  }, [id]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || runCount === 0 || activeFileRef.current !== selectedId) return;

    view.dispatch({ effects: setDiagnostics.of([]) });
    if (available === null) {
      setAnalysis({
        kind: "unavailable",
        message: yearText
          ? `Choose a year from ${MIN_BASELINE_YEAR} to ${MAX_BASELINE_YEAR}.`
          : "Enter a Baseline year.",
      });
      return;
    }
    if (new TextEncoder().encode(code).byteLength > MAX_SOURCE_BYTES) {
      setAnalysis({
        kind: "unavailable",
        message: "Use 8 KB of source or less.",
      });
      return;
    }

    setAnalysis({ kind: "checking" });
    const controller = new AbortController();
    requestRef.current = controller;
    const isCurrent = () =>
      !controller.signal.aborted &&
      requestRef.current === controller &&
      viewRef.current === view &&
      activeFileRef.current === selectedId &&
      view.state.doc.toString() === code;
    const timer = window.setTimeout(async () => {
      if (!isCurrent()) return;
      try {
        const result = await runLint(code, available, controller.signal, example?.language);
        if (!isCurrent()) return;
        const messages = result.messages.map((message) =>
          presentDiagnostic(message, example, code, available),
        );
        view.dispatch({ effects: setDiagnostics.of(messages) });
        setAnalysis({ kind: "complete", ...result, messages });
      } catch {
        if (!isCurrent()) return;
        setAnalysis({
          kind: "unavailable",
          message: "ESLint couldn’t finish the check.",
          retryable: true,
        });
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [available, code, example, runCount, runLint, selectedId, yearText]);

  function switchFile(nextId: PlaygroundExample["id"]) {
    const view = viewRef.current;
    const next = fileStatesRef.current.get(nextId);
    if (!view || !next || nextId === activeFileRef.current) return;

    requestRef.current?.abort();
    fileStatesRef.current.set(activeFileRef.current, view.state);
    activeFileRef.current = nextId;
    view.setState(next.update({ effects: setDiagnostics.of([]) }).state);
    setSelectedId(nextId);
    setCode(next.doc.toString());
    setAnalysis({ kind: "checking" });
    setRunCount((count) => count + 1);
  }

  function clearAnalysis() {
    requestRef.current?.abort();
    viewRef.current?.dispatch({ effects: setDiagnostics.of([]) });
    setAnalysis({ kind: "checking" });
    setRunCount((count) => count || 1);
  }

  function loadSource(source: string) {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === source) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: source },
    });
  }

  function reveal(message: LintDiagnostic) {
    const view = viewRef.current;
    if (!view) return;
    const anchor = offsetAt(view.state.doc, message.line, message.column);
    view.dispatch({ selection: { anchor }, scrollIntoView: true });
    view.focus();
  }

  const StatusIcon = status === "clean" ? CircleCheck : status === "issues" ? CircleX : Terminal;

  return (
    <div ref={panelRef} className={styles.root} data-status={status}>
      <div className={styles.toolbar}>
        <div className={styles.tabs} role="tablist" aria-label="Code examples">
          {examples.map((item, index) => (
            <button
              key={item.id}
              id={`${id}-tab-${item.id}`}
              className={styles.file}
              type="button"
              role="tab"
              aria-selected={item.id === selectedId}
              aria-controls={`${id}-tabpanel`}
              tabIndex={item.id === selectedId ? 0 : -1}
              onClick={() => switchFile(item.id)}
              onKeyDown={(event) => {
                const count = examples.length;
                let nextIndex: number;
                if (event.key === "ArrowRight") nextIndex = (index + 1) % count;
                else if (event.key === "ArrowLeft") nextIndex = (index + count - 1) % count;
                else if (event.key === "Home") nextIndex = 0;
                else if (event.key === "End") nextIndex = count - 1;
                else return;
                event.preventDefault();
                const next = examples[nextIndex];
                if (!next) return;
                switchFile(next.id);
                document.getElementById(`${id}-tab-${next.id}`)?.focus();
              }}
            >
              <span className={styles.fileIcon} data-language={item.language} aria-hidden="true">
                {item.language.toUpperCase()}
              </span>
              <span>{item.filename}</span>
            </button>
          ))}
        </div>

        <div className={styles.controls}>
          <span className={styles.targetLabel}>Target</span>
          <label className={styles.target}>
            {policy !== "year" && (
              <Image
                src={`/logos/baseline-${policy}-icon-dark.svg`}
                alt=""
                width={27}
                height={15}
                unoptimized
              />
            )}
            {policies.find(({ id }) => id === policy)?.label}
            <ChevronDown size={14} aria-hidden="true" />
            <select
              aria-label="Browser support target"
              name="target"
              value={policy}
              onChange={(event) => {
                const next = policies.find(({ id }) => id === event.target.value);
                if (!next) return;
                clearAnalysis();
                setPolicy(next.id);
              }}
            >
              {policies.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {policy === "year" && (
            <input
              className={styles.year}
              type="number"
              inputMode="numeric"
              min={MIN_BASELINE_YEAR}
              max={MAX_BASELINE_YEAR}
              step={1}
              value={yearText}
              aria-label="Baseline year"
              aria-invalid={available === null}
              aria-describedby={available === null ? `${id}-verdict` : undefined}
              name="baseline-year"
              onChange={(event) => {
                clearAnalysis();
                setYearText(event.target.value);
              }}
            />
          )}
        </div>
        <button
          className={styles.runButton}
          type="button"
          disabled={!editorReady || status === "checking"}
          aria-label="Run ESLint"
          onClick={() => {
            setAnalysis({ kind: "checking" });
            setRunCount((count) => count + 1);
          }}
        >
          <Play size={13} fill="currentColor" aria-hidden="true" /> Run
        </button>
      </div>

      <div id={`${id}-tabpanel`} role="tabpanel" aria-labelledby={`${id}-tab-${selectedId}`}>
        <div className={styles.editorFrame}>
          {!editorReady && (
            <pre className={styles.preview} aria-hidden="true">
              {code}
            </pre>
          )}
          <div className={styles.editor} ref={hostRef} />
        </div>

        <section className={styles.console} aria-label="ESLint output">
          <div className={styles.problemsHeader}>
            <h3>
              Problems <span className={styles.count}>{messages.length}</span>
            </h3>
            <p
              className={styles.verdict}
              id={`${id}-verdict`}
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {verdict}
            </p>
            {analysis.kind === "unavailable" && analysis.retryable ? (
              <button
                type="button"
                className={styles.reset}
                onClick={() => setRunCount((count) => count + 1)}
              >
                <RotateCcw size={13} aria-hidden="true" /> Retry
              </button>
            ) : canTryAlternative ? (
              <button
                type="button"
                className={styles.tryButton}
                onClick={() => loadSource(alternative.code)}
              >
                {alternativeFitsTarget ? "Try compatible code" : "Try alternative"}{" "}
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            ) : canReset ? (
              <button
                type="button"
                className={styles.reset}
                onClick={() => loadSource(example.code)}
              >
                <RotateCcw size={13} aria-hidden="true" /> Reset example
              </button>
            ) : null}
          </div>
          {messages.length > 0 ? (
            <ul className={styles.diagnostics} id={`${id}-diagnostics`}>
              {messages.map((message) => (
                <li key={`${message.line}:${message.column}:${message.kind}:${message.message}`}>
                  <button type="button" className={styles.problem} onClick={() => reveal(message)}>
                    <CircleX size={14} aria-hidden="true" />
                    <span className={styles.problemText}>{message.explanation}</span>
                    <code className={styles.location}>
                      {example?.filename} [{message.line}, {message.column}]
                    </code>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className={styles.emptyProblems}>
              <StatusIcon size={14} aria-hidden="true" />
              <span>
                {analysis.kind === "complete"
                  ? cleanMessage
                  : analysis.kind === "checking"
                    ? "Running ESLint locally…"
                    : analysis.kind === "unavailable"
                      ? "Check the target or retry the run."
                      : "Run ESLint to check this file."}
              </span>
            </div>
          )}
          <div className={styles.meta}>
            {analysis.kind === "complete" && (
              <span className={styles.version}>
                <ToolLogo src="/logos/eslint.svg" size={13} />
                ESLint {analysis.versions.eslint} · plugin {analysis.versions.plugin}
              </span>
            )}
            <p id={`${id}-privacy`}>
              <LockKeyhole size={11} aria-hidden="true" /> Your code stays in this browser
            </p>
          </div>
        </section>
        {example && <BrowserCompatibility example={example} code={code} />}
      </div>
    </div>
  );
}
