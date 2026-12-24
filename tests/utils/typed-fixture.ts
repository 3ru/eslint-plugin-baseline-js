import { promises as fs } from "node:fs";
import os from "node:os";
import { basename, dirname, join } from "node:path";
import parser, { type ParserOptions } from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import ts from "typescript";
import { expect } from "vitest";
import type { CommonRuleOptions } from "../../src/config";

const backend = process.env.BASELINE_TEST_BACKEND ?? "classic";
if (backend !== "classic" && backend !== "tsgo") {
  throw new Error(`Unknown test backend: ${backend}`);
}

export function typedLanguageOptions(tsconfigRootDir: string) {
  const parserOptions = {
    tsconfigRootDir,
    projectService: backend === "tsgo" ? { EXPERIMENTAL_backend: "tsgo" } : true,
    disallowAutomaticSingleRunInference: true,
  } satisfies ParserOptions;
  return { parser, parserOptions };
}

export async function createTypedFixture(
  source: string,
  {
    target = "ES2023",
    lib = [target, "DOM"],
    libReplacement,
    sample = "sample.ts",
    allowJs = sample === "sample.js",
    files = {},
  }: {
    target?: "ES2023" | "ESNext";
    lib?: string[];
    libReplacement?: boolean;
    sample?: "sample.ts" | "sample.d.ts" | "sample.js";
    allowJs?: boolean;
    files?: Record<string, string>;
  } = {},
) {
  const root = await fs.mkdtemp(join(os.tmpdir(), "baseline-js-typed-fixture-"));
  try {
    const samplePath = join(root, sample);
    const tsconfigPath = join(root, "tsconfig.json");
    const config = {
      compilerOptions: {
        target,
        module: "ESNext",
        moduleResolution: "Bundler",
        moduleDetection: "force",
        lib,
        libReplacement,
        allowJs,
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        types: [],
      },
      include: [sample],
    };
    await fs.writeFile(samplePath, `${source}\n`);
    for (const [path, contents] of Object.entries(files)) {
      await fs.mkdir(dirname(join(root, path)), { recursive: true });
      await fs.writeFile(join(root, path), contents);
    }
    await fs.writeFile(tsconfigPath, JSON.stringify(config));
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root, undefined, tsconfigPath);
    if (parsed.errors.length) {
      throw new Error(
        parsed.errors
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
          .join("\n"),
      );
    }
    return { root, samplePath, compilerOptions: parsed.options };
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true });
    throw error;
  }
}

export type TypedFixture = Awaited<ReturnType<typeof createTypedFixture>>;

async function lintFiles(
  { root }: TypedFixture,
  paths: string[],
  options: CommonRuleOptions,
  sourceType: "module" | "script" = "module",
) {
  const plugin = (await import("../../dist/index.mjs")).default;
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.{js,ts}"],
        languageOptions: { ...typedLanguageOptions(root), sourceType },
        plugins: { "baseline-js": { meta: plugin.meta, rules: plugin.rules } },
        rules: { "baseline-js/use-baseline": ["error", options] },
      },
    ],
  });
  return eslint.lintFiles(paths);
}

function expectNoTypeErrors({ samplePath, compilerOptions }: TypedFixture) {
  const program = ts.createProgram([samplePath], compilerOptions);
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
  ).toEqual([]);
}

export async function lintTypedFixture(
  fixture: TypedFixture,
  options: CommonRuleOptions,
  sourceType?: "module" | "script",
) {
  const results = await lintFiles(fixture, [fixture.samplePath], options, sourceType);
  return results.flatMap((result) => result.messages);
}

export async function lintTypedSource(code: string, options: CommonRuleOptions) {
  const fixture = await createTypedFixture(code, { target: "ESNext" });
  try {
    expectNoTypeErrors(fixture);
    const messages = await lintTypedFixture(fixture, options);
    expect(messages.some((message) => message.fatal)).toBe(false);
    return messages;
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
}

/** Lints programs as the modules of one project. Gives the messages of each. */
export async function lintTypedPrograms(sources: readonly string[], options: CommonRuleOptions) {
  const names = sources.map((_source, index) => `program${index}`);
  const files = Object.fromEntries(
    sources.map((source, index) => [`${names[index]}.ts`, `${source}\nexport {};\n`]),
  );
  const imports = names.map((name) => `import "./${name}";`).join("\n");
  const fixture = await createTypedFixture(imports, { target: "ESNext", files });
  try {
    expectNoTypeErrors(fixture);
    const paths = names.map((name) => join(fixture.root, `${name}.ts`));
    const results = await lintFiles(fixture, paths, options);
    const found = new Map(results.map(({ filePath, messages }) => [basename(filePath), messages]));
    const messages = names.map((name) => found.get(`${name}.ts`) ?? []);
    expect(messages.flat().filter(({ fatal }) => fatal)).toEqual([]);
    return messages;
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
}
