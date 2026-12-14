"use client";

import { ArrowDown, ArrowRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { AgentReplay } from "@/components/agent-replay";
import { BaselineEditor } from "@/components/baseline-editor";
import { AgentPrompt } from "@/components/install-command";
import type { PlaygroundExample } from "@/lib/editor-lint";
import { createPlaygroundClient } from "@/lib/playground-browser";
import { Ferns } from "./ascii-ferns";
import styles from "./landing.module.css";

export function LandingHero({
  children,
  examples,
  tools,
}: {
  children: ReactNode;
  examples: readonly PlaygroundExample[];
  tools: ReactNode;
}) {
  const [client] = useState(createPlaygroundClient);
  const [agents, setAgents] = useState(false);

  useEffect(() => () => client.close(), [client]);

  useEffect(() => {
    function followLink() {
      if (window.location.hash === "#agents") setAgents(true);
    }
    followLink();
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, []);

  function selectAudience(useAgents: boolean) {
    setAgents(useAgents);
    const url = new URL(window.location.href);
    url.hash = useAgents ? "agents" : "";
    window.history.replaceState(null, "", url);
  }

  return (
    <>
      <section id="agents" aria-labelledby="landing-title" className={styles.hero}>
        <Ferns />
        <div className={styles.heroCopy}>
          {children}
          <p className={styles.lead}>
            {agents
              ? "Help your agent catch JavaScript features and Web APIs your users’ browsers don’t support."
              : "A shopper can check out in Chrome but get stuck in Safari. Catch unsupported JavaScript and Web APIs as you type."}
          </p>
          <fieldset className={styles.audience}>
            <legend className="sr-only">Setup options</legend>
            <button type="button" aria-pressed={!agents} onClick={() => selectAudience(false)}>
              For developers
            </button>
            <button type="button" aria-pressed={agents} onClick={() => selectAudience(true)}>
              For agents
            </button>
          </fieldset>
          {agents ? (
            <AgentPrompt />
          ) : (
            <div className={styles.actions}>
              <a className={styles.primaryButton} href="#setup">
                Get started <ArrowRight size={17} aria-hidden="true" />
              </a>
              <a className={styles.secondaryButton} href="#playground">
                Try it live <ArrowDown size={16} aria-hidden="true" />
              </a>
            </div>
          )}
          {tools}
        </div>
      </section>
      {agents && (
        <div className={styles.replay}>
          <AgentReplay runLint={client.run} />
        </div>
      )}
      <section className={styles.playground} id="playground" aria-label="Live ESLint playground">
        <h2>Live playground</h2>
        <BaselineEditor examples={examples} runLint={client.run} />
      </section>
    </>
  );
}
