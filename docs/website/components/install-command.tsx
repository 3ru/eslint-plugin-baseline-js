"use client";

import { ArrowRight, ArrowUpRight, Check, ChevronDown, Copy, Terminal } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { ToolLogo } from "@/components/tool-logo";
import styles from "./install-command.module.css";

const managers = {
  npm: { install: "npm install", run: "npx" },
  pnpm: { install: "pnpm add", run: "pnpm exec" },
  yarn: { install: "yarn add", run: "yarn" },
  bun: { install: "bun add", run: "bunx" },
} as const;

function CopyButton({
  value,
  label,
  showLabel,
  onFailure,
}: {
  value: string;
  label: string;
  showLabel?: boolean;
  onFailure?: () => void;
}) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("Copied");
    } catch {
      onFailure?.();
      setFeedback("Select the text to copy");
    }
  }

  return (
    <button
      type="button"
      className={styles.copy}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      onClick={copy}
    >
      {feedback === "Copied" ? (
        <Check size={16} aria-hidden="true" />
      ) : (
        <Copy size={16} aria-hidden="true" />
      )}
      {showLabel && `Copy ${label}`}
      <span role="status">{feedback}</span>
    </button>
  );
}

const setupPrompt =
  "Add eslint-plugin-baseline-js to our linter. Check JavaScript and Web APIs for browser support. Fix one issue without changing behavior. Rerun lint and the project checks.";

export function AgentPrompt() {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className={styles.prompt}>
      <button
        className={styles.preview}
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        aria-label={expanded ? "Hide full prompt" : "Show full prompt"}
      >
        <Terminal size={16} aria-hidden="true" />
        <span className={styles.previewText}>{expanded ? "Setup prompt" : setupPrompt}</span>
        <span className={styles.shortPreview}>{expanded ? "Hide prompt" : "View prompt"}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <CopyButton
        value={setupPrompt}
        label="prompt"
        showLabel
        onFailure={() => setExpanded(true)}
      />
      <p id={id} hidden={!expanded}>
        {setupPrompt}
      </p>
    </div>
  );
}

type Setup = {
  id: string;
  logo: string;
  name: string;
  packages: string;
  filename: string;
  config: string;
  snippet: ReactNode;
  note: string;
  guide: string;
  run: string;
};

export function InstallCommand({ tools }: { tools: Setup[] }) {
  const [hash, setHash] = useState("");
  useEffect(() => {
    const sync = () => {
      const next = window.location.hash;
      setHash(next === "#setup-bun-canary" ? "#setup-bun" : next);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const tool = tools.find((item) => hash === `#setup-${item.id}`) ?? tools[0];
  const [preference, setManager] = useState<keyof typeof managers>();
  const manager = preference ?? (tool.id === "bun" ? "bun" : "npm");
  const id = useId();
  const install = `${managers[manager].install} -D ${tool.packages}`;
  const run = tool.id === "bun" ? tool.run : `${managers[manager].run} ${tool.run}`;
  const instructions = `Before submitting a change, run \`${run}\`. For each new \`baseline-js/use-baseline\` diagnostic, use an API that meets the project's Baseline target or explain why a fallback is needed. Run the check again after editing.`;
  return (
    <>
      <div className={styles.layout}>
        <div id="setup-bun-canary" className={styles.picker}>
          <nav aria-label="Linter setup">
            {tools.map(({ id, name, logo }) => (
              <a
                key={id}
                id={`setup-${id}`}
                href={`#setup-${id}`}
                aria-current={id === tool.id ? "true" : undefined}
                onClick={(event) => {
                  if (
                    event.metaKey ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.shiftKey ||
                    event.button !== 0
                  )
                    return;
                  event.preventDefault();
                  const next = event.currentTarget.hash;
                  if (next === window.location.hash) return;
                  window.history.pushState(null, "", next);
                  setHash(next);
                }}
              >
                <ToolLogo src={logo} size={25} />
                {name}
                <ArrowRight size={16} aria-hidden="true" />
              </a>
            ))}
          </nav>
          <p>{tool.note}</p>
          <a className={styles.guide} href={tool.guide}>
            <ToolLogo src={tool.logo} size={17} />
            {`${tool.name} guide`}
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
        <div className={styles.setup}>
          <div className={styles.topbar}>
            <fieldset className={styles.managers}>
              <legend className="sr-only">Package manager</legend>
              {(Object.keys(managers) as Array<keyof typeof managers>).map((name) => (
                <label key={name}>
                  <input
                    className="sr-only"
                    type="radio"
                    name={id}
                    checked={manager === name}
                    onChange={() => setManager(name)}
                    value={name}
                  />
                  <span>
                    <ToolLogo src={`/logos/ecosystem/${name}.svg`} size={16} />
                    {name}
                  </span>
                </label>
              ))}
            </fieldset>
            <CopyButton key={install} value={install} label="install command" />
          </div>
          <div className={styles.command}>
            <Terminal size={16} aria-hidden="true" />
            <code>{install}</code>
          </div>
          <div className={styles.topbar}>
            <span>{tool.filename}</span>
            <CopyButton key={tool.id} value={tool.config} label={`${tool.name} config`} />
          </div>
          <pre className={styles.config}>
            <code>{tool.snippet}</code>
          </pre>
          <div className={styles.run}>
            <div className={styles.command}>
              <Terminal size={16} aria-hidden="true" />
              <code>{run}</code>
            </div>
            <CopyButton key={run} value={run} label="lint command" />
          </div>
        </div>
      </div>
      <details className={styles.tooling}>
        <summary>How do I use this with CI or a coding agent?</summary>
        <p>
          Run <code>{run}</code> in CI.{" "}
          {tool.id === "eslint" || tool.id === "bun" ? (
            "The recommended config reports Baseline violations as errors."
          ) : (
            <>
              This example reports warnings. Change <code>warn</code> to <code>error</code> to fail
              the check.
            </>
          )}
        </p>
        <p>
          Add this to your agent instructions in <code>AGENTS.md</code>.
        </p>
        <div className={styles.instructions}>
          <code>{instructions}</code>
          <CopyButton key={run} label="agent instructions" value={instructions} />
        </div>
      </details>
    </>
  );
}
