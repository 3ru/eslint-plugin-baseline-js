import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as typescriptParser from "@typescript-eslint/parser";
import { ESLint } from "eslint";

/** Loaded when it is needed, so that a type check needs no build. */
const BUILT_PLUGIN = new URL("../../dist/index.mjs", import.meta.url).href;

/**
 * @typedef {{
 *   code: string,
 *   subjects?: readonly string[],
 *   featureId: string,
 *   target: number,
 * }} ExpectedReport A program, and what a diagnostic must say about it at a Baseline year.
 */

const TSCONFIG = {
  compilerOptions: {
    lib: ["ESNext"],
    module: "ESNext",
    moduleDetection: "force",
    moduleResolution: "Bundler",
    noEmit: true,
    target: "ESNext",
    types: [],
  },
};

/** @param {string} root @param {readonly ExpectedReport[]} expected */
async function createLinter(root, expected) {
  const { default: plugin } = await import(BUILT_PLUGIN);
  const targets = [...new Set(expected.map(({ target }) => target))];
  return new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: {
      files: ["*.ts"],
      languageOptions: {
        parser: typescriptParser,
        parserOptions: {
          disallowAutomaticSingleRunInference: true,
          projectService: true,
          tsconfigRootDir: root,
        },
      },
      plugins: Object.fromEntries(
        targets.map((target) => [`baseline-${target}`, { rules: plugin.rules }]),
      ),
      rules: Object.fromEntries(
        targets.map((target) => [
          `baseline-${target}/use-baseline`,
          ["error", { available: target, includeJsBuiltins: { preset: "auto" } }],
        ]),
      ),
    },
  });
}

/**
 * Lints each program with the built plugin and type information.
 *
 * @template {ExpectedReport} Expected
 * @param {readonly Expected[]} expected
 * @returns {Promise<Expected[]>} the expected reports that are missing
 */
export async function findMissingReports(expected) {
  if (expected.length === 0) return [];
  const root = await realpath(await mkdtemp(join(tmpdir(), "baseline-js-uses-")));
  try {
    await writeFile(join(root, "tsconfig.json"), JSON.stringify(TSCONFIG));
    const files = expected.map((_, index) => join(root, `use-${index}.ts`));
    await Promise.all(files.map((file, index) => writeFile(file, `${expected[index].code}\n`)));
    const linter = await createLinter(root, expected);
    const results = await linter.lintFiles(files);
    const messages = new Map(results.map(({ filePath, messages }) => [filePath, messages]));

    return expected.filter(({ code, featureId, subjects = [""], target }, index) => {
      const reports = messages.get(files[index]) ?? [];
      const error = reports.find(({ fatal }) => fatal);
      if (error) throw new Error(`${error.message} in ${code}`);
      return !reports.some(
        ({ message, ruleId }) =>
          ruleId === `baseline-${target}/use-baseline` &&
          message.endsWith(` Feature ID: ${featureId}.`) &&
          subjects.some((subject) => message.startsWith(subject)),
      );
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
