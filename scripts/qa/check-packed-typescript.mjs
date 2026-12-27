import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";

const ts7 = "7.1.2";
const backend = process.env.BASELINE_TEST_BACKEND ?? "classic";
const project = await mkdtemp(join(tmpdir(), "baseline-packed-"));
const sample = join(project, "sample.ts");

async function install() {
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--pack-destination", project, "--ignore-scripts", "--json"], {
      cwd: new URL("../../", import.meta.url),
      encoding: "utf8",
    }),
  );
  await writeFile(join(project, "package.json"), JSON.stringify({ private: true }));
  execFileSync(
    "npm",
    [
      "install",
      "--no-save",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      `eslint@${ESLint.version}`,
      `typescript@${ts7}`,
      `./${pack.filename}`,
    ],
    { cwd: project, stdio: "inherit" },
  );

  // An @typescript/native alias does not exercise the package named "typescript"
  // that the type tracer loads relative to its own entry point.
  const entry = createRequire(sample).resolve(pack.name);
  const esx = createRequire(entry).resolve("eslint-plugin-es-x");
  const tracer = createRequire(esx).resolve("eslint-type-tracer");
  assert.equal(createRequire(tracer)("typescript").version, ts7);
  return (await import(pathToFileURL(entry).href)).default;
}

const uses = [
  ["s.link", "html-wrapper-methods"],
  ["d.getYear", "date-get-year-set-year"],
  ["d.toGMTString", "date-to-gmt-string"],
  ["b.transfer", "transferable-arraybuffer"],
  ["b.detached", "transferable-arraybuffer"],
];
const code = [
  ...uses.map(([ref]) => `void ${ref};`),
  "export {};",
  "declare global { interface Date { getYear(): number; toGMTString(): string; } }",
  "declare const s: string, d: Date, b: ArrayBuffer;",
  "declare const item: { link: string; getYear(): number; toGMTString(): string; detached: boolean };",
  "const { link } = item;",
  "item.link; item.getYear(); item.toGMTString(); item.detached;",
].join("\n");

/**
 * @param {import("eslint").ESLint.Plugin} plugin
 * @param {"off" | "require"} useTypes
 */
async function lint(plugin, useTypes) {
  // The parser uses its supported compiler from this checkout. Only the packed
  // plugin and its dependencies resolve TypeScript by name from the consumer.
  const eslint = new ESLint({
    cwd: project,
    overrideConfigFile: true,
    overrideConfig: {
      files: ["*.ts"],
      languageOptions: {
        parser,
        parserOptions: {
          projectService: backend === "tsgo" ? { EXPERIMENTAL_backend: "tsgo" } : true,
          disallowAutomaticSingleRunInference: true,
          tsconfigRootDir: project,
        },
      },
      plugins: { "baseline-js": plugin },
      rules: {
        "baseline-js/use-baseline": ["error", { available: 2023, includeJsBuiltins: { useTypes } }],
      },
    },
  });
  const [result] = await eslint.lintFiles([sample]);
  assert.equal(result.fatalErrorCount, 0, JSON.stringify(result.messages));
  assert.deepEqual(
    result.messages.map(({ ruleId, line, column, endColumn, message }) => [
      ruleId,
      line,
      column,
      endColumn,
      /Feature ID: (.+)\.$/.exec(message)?.[1],
    ]),
    uses.map(([ref, featureId], i) => [
      "baseline-js/use-baseline",
      i + 1,
      useTypes === "off" ? 6 : 8,
      6 + ref.length,
      featureId,
    ]),
  );
}

try {
  const plugin = await install();
  await writeFile(sample, code);
  await writeFile(
    join(project, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { target: "ESNext", strict: true, types: [], noEmit: true },
      files: ["sample.ts"],
    }),
  );
  await lint(plugin, "off");
  await lint(plugin, "require");
  console.log(
    `Packed plugin passed with ESLint ${ESLint.version}, ${backend} parser, typescript@${ts7}.`,
  );
} finally {
  await rm(project, { recursive: true, force: true });
}
