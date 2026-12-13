"use client";

import { ChevronRight, CircleCheck, CircleX, FilePenLine, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { ToolLogo } from "@/components/tool-logo";
import { browserLogos } from "@/lib/browser-logos";
import type { LintDiagnostic } from "@/lib/editor-lint";
import type { PlaygroundRun, RunLint } from "@/lib/playground-browser";
import styles from "./agent-replay.module.css";

const target = 2023;
const edit = [
  ["context", "export function paymentURL(link) {"],
  ["removed", "  return URL.parse(link);"],
  ["added", "  try {"],
  ["added", "    return new URL(link);"],
  ["added", "  } catch (error) {"],
  ["added", "    if (error instanceof TypeError) return null;"],
  ["added", "    throw error;"],
  ["added", "  }"],
  ["context", "}"],
] as const;
const before = edit
  .filter(([kind]) => kind !== "added")
  .map(([, line]) => line)
  .join("\n");
const after = edit
  .filter(([kind]) => kind !== "removed")
  .map(([, line]) => line)
  .join("\n");

const additions = edit.filter(([kind]) => kind === "added").length;
const removals = edit.filter(([kind]) => kind === "removed").length;

type Session =
  | { kind: "checking" }
  | { kind: "complete"; issue: LintDiagnostic; versions: PlaygroundRun["versions"] }
  | { kind: "changed" }
  | { kind: "unavailable" };

function SessionDetails({ runLint }: { runLint: RunLint }) {
  const [session, setSession] = useState<Session>({ kind: "checking" });

  useEffect(() => {
    const controller = new AbortController();
    async function run() {
      try {
        const original = await runLint(before, target, controller.signal);
        const revised = await runLint(after, target, controller.signal);
        if (controller.signal.aborted) return;

        const [issue] = original.messages;
        if (
          original.messages.length === 1 &&
          issue.kind === "baseline" &&
          issue.message.includes("URL.parse") &&
          revised.messages.length === 0 &&
          original.versions.plugin === revised.versions.plugin &&
          original.versions.eslint === revised.versions.eslint
        ) {
          setSession({ kind: "complete", issue, versions: revised.versions });
        } else {
          setSession({ kind: "changed" });
        }
      } catch {
        if (!controller.signal.aborted) setSession({ kind: "unavailable" });
      }
    }
    void run();
    return () => {
      controller.abort();
    };
  }, [runLint]);

  return (
    <>
      <div
        className={styles.columns}
        data-session={session.kind}
        aria-busy={session.kind === "checking"}
      >
        {session.kind === "complete" ? (
          <>
            <div className={`${styles.step} ${styles.finding}`}>
              <CircleX className={styles.stepIcon} size={18} aria-hidden="true" />
              <div>
                <h3>1 issue</h3>
                <p>
                  <ToolLogo src={browserLogos.safari} size={15} /> Safari added{" "}
                  <code>URL.parse()</code> in version 18. On older versions, shoppers can’t open the
                  payment link.
                </p>
                <div className={styles.location}>
                  baseline-js/use-baseline · {session.issue.line}:{session.issue.column}
                </div>
              </div>
            </div>
            <div className={`${styles.step} ${styles.change}`}>
              <FilePenLine className={styles.stepIcon} size={18} aria-hidden="true" />
              <div>
                <h3>
                  Switched to <code>new URL()</code>
                </h3>
                <p>
                  Invalid links still return <code>null</code>.
                </p>
              </div>
            </div>
          </>
        ) : (
          <div className={styles.status}>
            {session.kind === "checking" && <p>Checking checkout against Baseline {target}…</p>}
            {session.kind === "unavailable" && (
              <p>ESLint couldn’t run. Select Replay to try again.</p>
            )}
            {session.kind === "changed" && (
              <p>
                The current lint results differ from this recording. Try the code in the playground
                below.
              </p>
            )}
          </div>
        )}
        <div className={styles.patch} aria-live="off">
          <div className={styles.file}>
            <span>
              <FilePenLine size={15} aria-hidden="true" />
              <code>checkout.js</code>
            </span>
            <span className={styles.counts}>
              <span>+{additions}</span>
              <span>−{removals}</span>
            </span>
          </div>
          <pre className={styles.diff}>
            <code>
              {edit.map(([kind, line]) => (
                <span key={line} className={styles[kind]}>
                  <span className={styles.sign}>
                    {kind === "removed" ? "−" : kind === "added" ? "+" : " "}
                  </span>
                  {line}
                </span>
              ))}
            </code>
          </pre>
        </div>
        {session.kind === "complete" && (
          <div className={`${styles.step} ${styles.clean}`}>
            <CircleCheck className={styles.stepIcon} size={18} aria-hidden="true" />
            <div>
              <h3>0 issues</h3>
              <p>The same check now passes for Baseline {target}.</p>
            </div>
          </div>
        )}
      </div>
      <footer className={styles.footer}>
        <span>Recorded agent edit · Live ESLint checks</span>
        {session.kind === "complete" && (
          <span>
            <ToolLogo src="/logos/ecosystem/eslint.svg" size={13} /> ESLint{" "}
            {session.versions.eslint} · plugin {session.versions.plugin}
          </span>
        )}
      </footer>
    </>
  );
}

export function AgentReplay({ runLint }: { runLint: RunLint }) {
  const [replay, setReplay] = useState(0);
  return (
    <section className={styles.panel} aria-labelledby="agent-session-title">
      <header className={styles.header}>
        <h2 id="agent-session-title" className="sr-only">
          Agent session
        </h2>
        <p className={styles.task}>
          <ChevronRight size={18} aria-hidden="true" />
          <span>
            Check if checkout works across the browsers we support. Fix any issues you find.
          </span>
        </p>
        <button
          type="button"
          title="Replay"
          aria-label="Replay"
          onClick={() => setReplay((value) => value + 1)}
        >
          <RotateCcw size={15} aria-hidden="true" /> <span>Replay</span>
        </button>
      </header>
      <div aria-live="polite">
        <SessionDetails key={replay} runLint={runLint} />
      </div>
    </section>
  );
}
