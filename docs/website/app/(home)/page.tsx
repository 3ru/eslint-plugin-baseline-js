import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { codeToTokens } from "shiki";
import { GithubIcon } from "@/components/github-icon";
import { InstallCommand } from "@/components/install-command";
import { ToolLogo } from "@/components/tool-logo";
import { baselineAvailability } from "@/lib/editor-lint";
import { createMetadata } from "@/lib/metadata";
import { playgroundExamples } from "@/lib/playground-examples";
import { FernMotionProvider, Ferns } from "./ascii-ferns";
import { integrations } from "./integrations";
import styles from "./landing.module.css";
import { LandingHero } from "./landing-hero";
import { projects } from "./projects";

const repository = "https://github.com/3ru/eslint-plugin-baseline-js";
const baselineGuide = "https://web-platform-dx.github.io/baseline/";
const stages = [
  { status: "limited", copy: "At least one core browser lacks support." },
  {
    status: "newly",
    copy: "Support reached all core browsers within the last 30 months.",
  },
  { status: "widely", copy: "All core browsers have supported it for at least 30 months." },
] as const;
const stageFeatures = playgroundExamples.flatMap(({ compatibility, alternative }) =>
  alternative ? [compatibility, alternative.compatibility] : [compatibility],
);

export const metadata: Metadata = createMetadata({
  title: { absolute: "eslint-plugin-baseline-js | Browser compatibility linting" },
  description:
    "Catch JavaScript features and Web APIs your users’ browsers may not support. Try eslint-plugin-baseline-js in the live editor or add it to your linter.",
  openGraph: { siteName: "eslint-plugin-baseline-js" },
  icons: { icon: "/logos/sprig.svg" },
});

export default async function HomePage() {
  const tools = await Promise.all(
    integrations.map(async (tool) => {
      const { tokens } = await codeToTokens(tool.config, {
        lang: tool.lang,
        theme: "github-dark-default",
      });
      return {
        ...tool,
        snippet: tokens.map((line, index) => [
          index > 0 ? "\n" : "",
          ...line.map(({ offset, content, color }) => (
            <span key={offset} style={{ color }}>
              {content}
            </span>
          )),
        ]),
      };
    }),
  );
  return (
    <>
      <link
        rel="license"
        href="/logos/credits.txt"
        title="Baseline artwork by Google LLC (CC BY-ND 4.0) and other logo credits"
      />
      <a className={styles.skipLink} href="#main-content">
        Skip to content
      </a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.wordmark} href="/">
            <Image src="/logos/sprig.svg" width={26} height={26} alt="" unoptimized />
            <span>
              <span className={styles.prefix}>eslint-plugin-</span>baseline-js
            </span>
          </Link>
          <nav aria-label="Main">
            <a className={styles.desktopLink} href="#playground">
              Playground
            </a>
            <a className={styles.desktopLink} href="#baseline">
              How it works
            </a>
            <a className={styles.desktopLink} href="#setup">
              Setup
            </a>
            <Link href="/docs">Docs</Link>
            <a aria-label="GitHub" className={styles.github} href={repository}>
              <GithubIcon width="18" height="18" />
              <span>GitHub</span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      <FernMotionProvider>
        <main id="main-content">
          <LandingHero
            examples={playgroundExamples}
            tools={
              <nav className={styles.toolRow} aria-label="Integrations">
                {integrations.map((tool) => (
                  <a key={tool.id} href={`#setup-${tool.id}`}>
                    <ToolLogo src={tool.logo} size={21} />
                    {tool.name}
                  </a>
                ))}
              </nav>
            }
          >
            <h1 id="landing-title">
              Works in your browser.
              <br />
              What about theirs?
            </h1>
          </LandingHero>

          <div className={styles.guide}>
            <section className={styles.projects} id="projects" aria-labelledby="projects-heading">
              <h2 id="projects-heading">Used in open source projects from</h2>
              <ul className={styles.projectList}>
                {projects.map((project) => (
                  <li key={project.name}>
                    <span className={styles.projectName}>
                      <Image
                        src={project.logo}
                        alt=""
                        width={project.wordmark?.width ?? 28}
                        height={project.wordmark?.height ?? 28}
                        unoptimized
                      />
                      <span className={project.wordmark ? "sr-only" : undefined}>
                        {project.name}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section
              className={styles.definition}
              id="baseline"
              aria-labelledby="definition-heading"
            >
              <div id="targets">
                <Image
                  src="/logos/baseline/wordmark-dark.svg"
                  alt="Baseline"
                  width={120}
                  height={26}
                  unoptimized
                />
                <h2 id="definition-heading">When can you use a new feature?</h2>
                <p>
                  Baseline tells you when a feature works across Chrome, Edge, Firefox, and Safari.
                  Pick a level or year. Your linter flags features that are too new for that target.
                </p>
                <a className={styles.textLink} href={baselineGuide}>
                  How Baseline works <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              </div>
              <dl className={styles.stages}>
                {stages.map(({ status, copy }) => {
                  const feature = stageFeatures.find((feature) => feature.status === status);
                  return (
                    <div key={status}>
                      <dt>
                        <Image
                          src={`/logos/baseline/${status}-icon-dark.svg`}
                          alt=""
                          width={31}
                          height={17}
                          unoptimized
                        />
                        {baselineAvailability[status]}
                      </dt>
                      <dd>
                        {copy}
                        {feature && (
                          <a href={feature.reference} className={styles.reference}>
                            <code>{feature.name}</code> on MDN{" "}
                            <ArrowUpRight size={14} aria-hidden="true" />
                          </a>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </section>

            <section className={styles.section} id="setup" aria-labelledby="setup-heading">
              <div className={styles.intro}>
                <h2 id="setup-heading">Add browser checks to your linter.</h2>
                <p>Choose your tools. Each example starts with Baseline Widely available.</p>
              </div>
              <InstallCommand tools={tools} />
              <div className={styles.setupLinks}>
                <Link className={styles.textLink} href="/docs">
                  <ToolLogo src="/logos/ecosystem/eslint.svg" size={17} />
                  ESLint setup <ArrowRight size={15} aria-hidden="true" />
                </Link>
                <Link href="/docs#add-typescript">TypeScript</Link>
                <Link href="/docs/compatibility">Compare linter support</Link>
              </div>
            </section>
          </div>

          <section className={styles.closing} aria-labelledby="closing-heading">
            <Ferns />
            <div className={styles.closingCopy}>
              <h2 id="closing-heading">
                Support more browsers.
                <br />
                Reach more people.
              </h2>
              <div className={styles.actions}>
                <a className={styles.primaryButton} href="#setup">
                  Get started <ArrowRight size={17} aria-hidden="true" />
                </a>
                <a className={styles.secondaryButton} href={repository}>
                  <GithubIcon width="17" height="17" /> Star on GitHub
                </a>
              </div>
            </div>
          </section>
        </main>
      </FernMotionProvider>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>Open source under MIT</span>
          <span className={styles.award}>
            <AwardIcon />
            2025 Google Hackathon Winner
          </span>
        </div>
      </footer>
    </>
  );
}

function AwardIcon() {
  return (
    <svg
      className={styles.awardIcon}
      width="26"
      height="26"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M9.3 7H4.5v3.3c0 3.7 2.4 6.1 6.4 6.6l-.6-2.5c-2.3-.4-3.6-1.8-3.6-4.1V9.2h2.9ZM22.7 7h4.8v3.3c0 3.7-2.4 6.1-6.4 6.6l.6-2.5c2.3-.4 3.6-1.8 3.6-4.1V9.2h-2.9Z"
        fill="#D49A37"
      />
      <path
        d="M4.5 7h4.8l.3 2.2H6.7v1.1c0 2.3 1.3 3.7 3.6 4.1l.2.8c-3.5-.6-5.2-2.7-5.2-5.5V7.8h-.8ZM22.7 7h4.8v.8h-4.9Z"
        fill="#F7D37B"
      />
      <path d="M8.5 5.8h15l-1.4 8.6c-.6 3.8-3 6.4-6.1 6.4s-5.5-2.6-6.1-6.4Z" fill="#DDA331" />
      <path d="M8.5 5.8h4.8l1.2 12.8c-2.4-1-3.8-2.9-4.2-5.5Z" fill="#F7CD6A" />
      <path d="M13.3 5.8h6.2l-1.3 12L16 20l-1.5-1.4Z" fill="#EABB4D" />
      <path d="M19.5 5.8h4l-1.4 8.6c-.6 3.8-3 6.4-6.1 6.4v-.9l2.2-2.1Z" fill="#AE701E" />
      <path d="M8.1 5.3h15.8v1.8H8.1Z" fill="#FFE2A0" />
      <path d="M8.1 6.4h15.8v.7H8.1Z" fill="#DFA63F" />
      <path d="M14.3 20.3h3.4v4.6h-3.4Z" fill="#D49A37" />
      <path d="M14.3 20.3h1.4v4.6h-1.4Z" fill="#F7CD6A" />
      <path d="m12 24.3-1.5 3.1h11L20 24.3Z" fill="#EABB4D" />
      <path d="m17.1 24.3 1.4 3.1h3L20 24.3Z" fill="#AE701E" />
      <path d="M9.8 27h12.4v1.9H9.8Z" fill="#D49A37" />
      <path d="M9.8 27h12.4v.7H9.8Z" fill="#FFE2A0" />
      <g fill="#FFF4CC">
        <path
          className={styles.awardGlint}
          d="m25.8.8.8 2.5 2.5.8-2.5.8-.8 2.5-.8-2.5-2.5-.8 2.5-.8Z"
        />
        <path
          className={`${styles.awardGlint} ${styles.awardGlintSecond}`}
          d="m4.7 2.5.55 1.65 1.65.55-1.65.55-.55 1.65-.55-1.65-1.65-.55 1.65-.55Z"
        />
        <path
          className={`${styles.awardGlint} ${styles.awardGlintThird}`}
          d="m26.4 17.1.6 1.8 1.8.6-1.8.6-.6 1.8-.6-1.8-1.8-.6 1.8-.6Z"
        />
      </g>
    </svg>
  );
}
