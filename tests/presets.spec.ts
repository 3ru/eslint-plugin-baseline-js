import { promises as fs } from "node:fs";
import os from "node:os";
import { basename, join } from "node:path";
import parser from "@typescript-eslint/parser";
import { ESLint, type Linter } from "eslint";
import { defineConfig } from "eslint/config";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import { reportingPolicyFor } from "./utils/policy";
import { typedLanguageOptions } from "./utils/typed-fixture";

const register = { plugins: { "baseline-js": plugin } };
const sources = ["source.ts", "component.tsx", "module.mts", "common.cts"];

const bigint = { featureId: "bigint", code: "export const id = 1n;", line: 1, column: 19 };
const groupBy = {
  featureId: "array-group",
  code: "export const groups = Object.groupBy([1, 2], String);",
  line: 1,
  column: 30,
};
const difference = {
  featureId: "set-methods",
  code: "const seen: Set<number> = new Set([1]);\nseen.difference(new Set([2]));\nexport {};",
  line: 2,
  column: 6,
};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function project(files: Record<string, string>, include = Object.keys(files)) {
  const root = await fs.mkdtemp(join(os.tmpdir(), "baseline-js-presets-"));
  roots.push(root);
  const module = { module: "ESNext", moduleResolution: "Bundler" };
  const compilerOptions = { ...module, target: "ESNext", allowJs: true, types: [] };
  const tsconfig = JSON.stringify({ compilerOptions, include });
  for (const [name, contents] of Object.entries({ ...files, "tsconfig.json": tsconfig })) {
    await fs.writeFile(join(root, name), contents);
  }
  return root;
}

function everySource<T>(value: T): Record<string, T> {
  return Object.fromEntries(sources.map((file) => [file, value]));
}

async function lint(cwd: string, overrideConfig: Linter.Config[]) {
  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig });
  const results = await eslint.lintFiles(["."]);
  return Object.fromEntries(
    results.map(({ filePath, messages }) => [
      basename(filePath),
      messages.map(({ fatal, message, line, column, severity }) =>
        fatal ? message : { message, line, column, severity },
      ),
    ]),
  );
}

function report({ featureId, line, column }: typeof bigint, severity = 2) {
  const message = expect.stringContaining(`Feature ID: ${featureId}.`);
  return [{ message, line, column, severity }];
}

describe.each([
  ["baseline", bigint],
  ["recommended-ts", difference],
] as const)("%s in TypeScript files", (name, usage) => {
  const [preset] = [
    plugin.configs[name]({ available: reportingPolicyFor(usage.featureId) }),
  ].flat();

  it("checks .ts, .tsx, .mts and .cts by default", async () => {
    const root = await project(everySource(usage.code));
    const config = { ...preset, languageOptions: typedLanguageOptions(root) };
    expect(await lint(root, [register, config])).toEqual(everySource(report(usage)));
  });

  it("respects a narrower parser project with an explicit `files` scope", async () => {
    const root = await project(everySource(usage.code), ["*.ts", "*.tsx"]);
    const scope = { files: ["**/*.{ts,tsx}"], languageOptions: typedLanguageOptions(root) };
    const typed = [register, { ...preset, ...scope }];
    const checked = { "source.ts": report(usage), "component.tsx": report(usage) };
    expect(await lint(root, typed)).toEqual(checked);
    const extended = defineConfig({ ...register, ...scope, extends: [preset] });
    expect(await lint(root, extended)).toEqual(checked);

    const untyped = { files: ["**/*.{ts,tsx,mts,cts}"], languageOptions: { parser } };
    expect(await lint(root, [untyped, ...typed])).toEqual({ ...everySource([]), ...checked });
  });
});

describe("recommended in JavaScript files", () => {
  it.each([
    { ...difference, code: "const seen = new Set([1]);\nseen.difference(new Set([2]));" },
    {
      featureId: "check-visibility",
      code: 'const title = document.createElement("h1");\ntitle.checkVisibility();',
      line: 2,
      column: 7,
    },
  ])("reports $featureId where the parser provides types", async (usage) => {
    const root = await project({ "script.js": usage.code });
    const preset = plugin.configs.recommended({ available: reportingPolicyFor(usage.featureId) });
    const typed = { ...preset, languageOptions: typedLanguageOptions(root) };
    expect(await lint(root, [register, typed])).toEqual({ "script.js": report(usage) });
    expect(await lint(root, [register, preset])).toEqual({ "script.js": [] });
  });
});

describe("plugin configs", () => {
  const usages = [
    ["baseline", "script.js", bigint],
    ["recommended", "script.js", groupBy],
    ["recommended-ts", "source.ts", difference],
  ] as const;

  it.each(usages)("%s() accepts a target and a severity", async (name, file, usage) => {
    const root = await project({ [file]: usage.code });
    const preset = plugin.configs[name]({
      baseline: reportingPolicyFor(usage.featureId),
      level: "warn",
    });
    const reports = await lint(root, [
      register,
      { files: ["**/*.ts"], languageOptions: typedLanguageOptions(root) },
      ...[preset].flat(),
    ]);
    expect(reports).toEqual({ [file]: report(usage, 1) });
  });

  async function rulesOf(file: string, config: Linter.Config[]) {
    const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: config });
    return (await eslint.calculateConfigForFile(file))?.rules;
  }

  it.each(usages)("%s ignores an option that is null or undefined", async (name, file) => {
    const configure = plugin.configs[name] as (options?: object) => Linter.Config;
    const rulesWith = (options?: object) =>
      rulesOf(file, [register, ...[configure(options)].flat()]);
    const defaults = await rulesWith();
    for (const option of ["available", "baseline", "level", "env"]) {
      expect(await rulesWith({ [option]: null })).toEqual(defaults);
      expect(await rulesWith({ [option]: undefined })).toEqual(defaults);
    }
    expect(await rulesWith({ available: null, baseline: 2020 })).toEqual(
      await rulesWith({ available: 2020 }),
    );
  });

  it.each(usages)("extends takes %s by name or as a call", async (name, file) => {
    const preset = plugin.configs[name]();
    const byName = defineConfig({ ...register, extends: [`baseline-js/${name}`] });
    const byCall = defineConfig({ ...register, extends: [preset] });
    const rules = await rulesOf(file, [register, ...[preset].flat()]);

    expect(rules).toHaveProperty(["baseline-js/use-baseline"]);
    const files = name === "recommended" ? [file] : [file, "module.mts", "common.cts"];
    for (const path of files) {
      expect(await rulesOf(path, byName), path).toEqual(rules);
      expect(await rulesOf(path, byCall), path).toEqual(rules);
    }
    expect(byName.map((config) => config.name)).toContainEqual(
      expect.stringContaining(`baseline-js/${name}`),
    );
  });

  it.each(usages)("%s stops ESLint if it is passed without a call", (name) => {
    expect(() => defineConfig(plugin.configs[name] as Linter.Config)).toThrow();
  });

  it.each(usages)("extends finds %s under another plugin name", async (name, file) => {
    const config = defineConfig({ plugins: { compat: plugin }, extends: [`compat/${name}`] });
    expect(await rulesOf(file, config)).toHaveProperty(["compat/use-baseline"]);
  });
});
