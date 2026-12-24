import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { createConsumerProject, repository } from "./utils/consumer-project";

const PAGES = "docs/website/content/docs";

interface Block {
  language: string;
  /** The title of the block, or the file that the text above it names last. */
  file: string | undefined;
  code: string;
  line: number;
}

function readBlocks(page: string, from = "", to = ""): Block[] {
  const text = readFileSync(join(repository, page), "utf8");
  const start = from ? text.indexOf(`\n${from}\n`) : 0;
  const end = to ? text.indexOf(`\n${to}\n`, start) : text.length;
  if (start < 0 || end < 0) throw new Error(`${page} has no section from ${from} to ${to}`);
  const blocks: Block[] = [];
  let previous = start;
  for (const match of text.slice(start, end).matchAll(/^```(\w+)(.*)\n([\s\S]*?)^```$/gm)) {
    const [fence, language, attributes, code] = match;
    const position = start + match.index;
    const named = [...text.slice(previous, position).matchAll(/`([\w.]+\.(?:mjs|js|ts|json))`/g)];
    const file = /title="([^"]+)"/.exec(attributes)?.[1] ?? named.at(-1)?.[1];
    blocks.push({ language, file, code, line: text.slice(0, position).split("\n").length });
    previous = position + fence.length;
  }
  return blocks;
}

const oneLine = (text: string) => stripVTControlCharacters(text).trim().replace(/\s+/g, " ");

async function lintProject(files: Record<string, string>) {
  const eslint = new ESLint({ cwd: await createConsumerProject(files) });
  const results = await eslint.lintFiles(["."]);
  const formatter = await eslint.loadFormatter("stylish");
  return {
    messages: results.flatMap((result) => result.messages.map(({ message }) => message)),
    printed: oneLine(await formatter.format(results)),
  };
}

describe("a guide ends in the report that it prints", () => {
  it.each([
    ["README.md", "### JavaScript", "### TypeScript"],
    ["README.md", "### TypeScript", "## Presets"],
    [`${PAGES}/index.mdx`, "## Quick Start", "## Add TypeScript"],
    [`${PAGES}/index.mdx`, "## Add TypeScript", "## Use mapped rules without extra API checks"],
    [`${PAGES}/examples.mdx`, "## TypeScript", "## Mixed JavaScript and TypeScript"],
  ])("%s, %s", async (page, from, to) => {
    const blocks = readBlocks(page, from, to);
    const files: Record<string, string> = {};
    for (const { language, file, code } of blocks) {
      if (file && ["js", "ts", "json"].includes(language)) files[file] ??= code;
    }
    const report = blocks.find(({ language }) => language === "text")?.code ?? "";
    const { messages, printed } = await lintProject(files);

    expect(messages).toHaveLength(1);
    expect(oneLine(report)).toContain("Feature ID: ");
    // ESLint prints a message without its last period.
    expect(printed).toContain(oneLine(report).replace(/\.$/, ""));
  });
});

const TARGETS = { "Widely available": "widely", "Newly available": "newly" } as const;

function configWith(rules: string) {
  return `import baselineJs from "eslint-plugin-baseline-js";
    export default [{ plugins: { "baseline-js": baselineJs }, ${rules} }];`;
}

function configFor(target: string) {
  const available = target in TARGETS ? TARGETS[target as keyof typeof TARGETS] : Number(target);
  const rules = { "baseline-js/use-baseline": ["error", { available }] };
  return configWith(`rules: ${JSON.stringify(rules)}`);
}

describe("the options page", () => {
  const page = `${PAGES}/config.mdx`;
  const targetOf = (message: string) => /your Baseline (.+?) target/.exec(message)?.[1] ?? "";

  it("prints the message of each sample", async () => {
    const blocks = readBlocks(page, "## Messages", "## Standalone rules");
    const samples = blocks.flatMap((block, index) =>
      block.language === "js" ? [[block.code, oneLine(blocks[index + 1].code)]] : [],
    );
    expect(samples.length).toBeGreaterThan(0);
    for (const [code, message] of samples) {
      const files = { "example.js": code, "eslint.config.mjs": configFor(targetOf(message)) };
      expect((await lintProject(files)).messages).toEqual([message]);
    }
  });

  it("ignores one syntax by the compat key of its report", async () => {
    const [report, ignore] = readBlocks(
      page,
      "### Ignore one API or syntax",
      "## Legacy config (.eslintrc)",
    );
    const message = oneLine(report.code);
    const code = "export const name = user?.name;";
    const lintWith = async (config: string) =>
      (await lintProject({ "example.js": code, "eslint.config.mjs": config })).messages;

    await expect(lintWith(configFor(targetOf(message)))).resolves.toEqual([message]);
    await expect(lintWith(configWith(ignore.code))).resolves.toEqual([]);
  });
});

const pages = readdirSync(join(repository, PAGES), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".mdx"))
  .map((name) => `${PAGES}/${name}`);
const configs = ["README.md", ...pages].flatMap((page) =>
  readBlocks(page).flatMap(({ language, code, line }) => {
    if (language !== "js" || !/eslint-plugin-baseline-js|baseline-js\/use-baseline/.test(code))
      return [];
    return [
      { place: `${page}:${line}`, config: code.startsWith("rules:") ? configWith(code) : code },
    ];
  }),
);

it.each(configs)("$place is a config that ESLint accepts", async ({ config }) => {
  const cwd = await createConsumerProject({ "eslint.config.mjs": config });
  const eslint = new ESLint({ cwd });
  const rules = await Promise.all(
    ["src/file.js", "src/file.ts"].map(
      async (file) => (await eslint.calculateConfigForFile(file))?.rules ?? {},
    ),
  );
  expect(rules.some((enabled) => "baseline-js/use-baseline" in enabled)).toBe(true);
});
