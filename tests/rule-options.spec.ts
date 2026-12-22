import parser from "@typescript-eslint/parser";
import { ESLint, type Linter } from "eslint";
import { describe, expect, it, vi } from "vitest";
import type { CommonRuleOptions } from "../src/config";

vi.mock("../src/baseline/data/features.api", () => ({
  default: {
    "fixture-2015": {
      name: "Fixture 2015",
      status: { baseline: "high", baseline_low_date: "2015-01-01" },
    },
    "fixture-2030": {
      name: "Fixture 2030",
      status: { baseline: "low", baseline_low_date: "2030-01-01" },
    },
    "fixture-limited": { name: "Fixture limited", status: { baseline: false } },
  },
}));
vi.mock("../src/baseline/data/descriptors.api", () => ({
  default: ["2015", "2030", "limited"].map((id) => ({
    featureId: `fixture-${id}`,
    kind: "callGlobal",
    name: `fixture_${id}`,
    compatKey: `fixture.${id}`,
  })),
}));

import plugin from "../src";

const code = "fixture_2015();\nfixture_2030();\nfixture_limited();";

async function lint(options: CommonRuleOptions, languageOptions: Linter.LanguageOptions = {}) {
  const rule: Linter.RuleEntry = ["error", { includeWebApis: true, ...options }];
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      languageOptions,
      plugins: { "baseline-js": plugin as unknown as ESLint.Plugin },
      rules: { "baseline-js/use-baseline": rule },
    },
  });
  const [{ messages }] = await eslint.lintText(code, { filePath: "sample.js" });
  return messages.map(({ line, message }) => `${line}: ${message}`);
}

const reports = {
  widely: [
    "2: 'fixture_2030' does not meet your Baseline Widely available target. It is Baseline Newly available. Feature ID: fixture-2030.",
    "3: 'fixture_limited' does not meet your Baseline Widely available target. It has Limited availability. Feature ID: fixture-limited.",
  ],
  newly: [
    "3: 'fixture_limited' does not meet your Baseline Newly available target. It has Limited availability. Feature ID: fixture-limited.",
  ],
  2014: [
    "1: 'fixture_2015' does not meet your Baseline 2014 target. Its Baseline year is 2015. Feature ID: fixture-2015.",
    "2: 'fixture_2030' does not meet your Baseline 2014 target. Its Baseline year is 2030. Feature ID: fixture-2030.",
    "3: 'fixture_limited' does not meet your Baseline 2014 target. It has Limited availability. Feature ID: fixture-limited.",
  ],
  2030: [
    "3: 'fixture_limited' does not meet your Baseline 2030 target. It has Limited availability. Feature ID: fixture-limited.",
  ],
};
const targets = ["widely", "newly", 2014, 2030] as const;

describe("Baseline target", () => {
  it.each(targets)("applies %s from available and from baseline", async (target) => {
    await expect(lint({ available: target })).resolves.toEqual(reports[target]);
    await expect(lint({ baseline: target })).resolves.toEqual(reports[target]);
  });

  it("uses available when both options are set", async () => {
    await expect(lint({ available: "newly", baseline: 2014 })).resolves.toEqual(reports.newly);
    await expect(lint({ baseline: "newly", available: 2014 })).resolves.toEqual(reports[2014]);
  });

  it("is Widely available when neither option is set", async () => {
    await expect(lint({})).resolves.toEqual(reports.widely);
  });
});

describe.each([
  { name: "the default parser", languageOptions: {} },
  { name: "a TypeScript parser without a project", languageOptions: { parser } },
])("type information with $name", ({ languageOptions }) => {
  it.each(["includeWebApis", "includeJsBuiltins"])("fails if %s requires it", async (option) => {
    await expect(lint({ [option]: { useTypes: "require" } }, languageOptions)).rejects.toThrow(
      `'${option}' sets useTypes to 'require', but the parser provided no type information`,
    );
  });

  it.each<CommonRuleOptions["includeWebApis"]>([
    { useTypes: "auto" },
    { preset: "auto" },
    { preset: "type-aware" },
    { preset: "type-aware", useTypes: "off" },
  ])("runs the checks that need none under %j", async (includeWebApis) => {
    await expect(lint({ available: "newly", includeWebApis }, languageOptions)).resolves.toEqual(
      reports.newly,
    );
  });
});
