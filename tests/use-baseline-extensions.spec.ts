import typescriptParser from "@typescript-eslint/parser";
import type { Rule } from "eslint";
import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import vueParser from "vue-eslint-parser";
import plugin from "../dist/index.mjs";
import { reportingPolicyFor } from "./utils/policy";

const rule = (plugin as unknown as { rules: Record<string, Rule.RuleModule> }).rules[
  "use-baseline"
] as Rule.RuleModule;

const vueTester = new RuleTester({
  languageOptions: {
    parser: vueParser,
    parserOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
  },
});

const reactTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

describe("use-baseline across common frontend hosts", () => {
  it("lints Vue SFCs when the project supplies vue-eslint-parser", () => {
    vueTester.run("baseline-js/use-baseline (vue sfc)", rule, {
      valid: [
        {
          filename: "Component.vue",
          code: `<template><div>{{ foo ?? "fallback" }}</div></template>
<script setup>
const value = foo ?? "fallback";
</script>`,
          options: [{ available: "widely" }],
        },
      ],
      invalid: [
        {
          filename: "Component.vue",
          code: `<template><div>{{ foo }}</div></template>
<script setup>
const t = Temporal.Now.instant();
</script>`,
          options: [{ available: reportingPolicyFor("temporal") }],
          errors: [{ message: /temporal/i }],
        },
      ],
    });
  });

  it("keeps an import that only the template of a component uses", () => {
    const options = [{ available: reportingPolicyFor("css-modules") }];
    const tester = new RuleTester({
      languageOptions: { parser: vueParser, parserOptions: { parser: typescriptParser } },
    });
    tester.run("baseline-js/use-baseline (vue import)", rule, {
      valid: [
        {
          filename: "sheet.ts",
          code: 'import sheet from "./sheet.css" with { type: "css" };',
          languageOptions: { parser: typescriptParser },
          options,
        },
        {
          filename: "Component.vue",
          code: `<script lang="ts">
import sheet, { type Rule } from "./sheet.css" with { type: "css" };
export type Sheet = typeof sheet;
</script>
<template><p></p></template>`,
          options,
        },
      ],
      invalid: [
        {
          filename: "Component.vue",
          code: `<script setup lang="ts">
import sheet from "./sheet.css" with { type: "css" };
</script>
<template><p>{{ sheet.cssRules.length }}</p></template>`,
          options,
          errors: [{ message: /css-modules/ }],
        },
        {
          filename: "Component.vue",
          code: `<script setup lang="ts">
import sheet from "./sheet.css" with { type: "css" };
type Sheet = typeof sheet;
</script>
<template><p>{{ sheet.cssRules.length }}</p></template>`,
          options,
          errors: [{ message: /css-modules/ }],
        },
      ],
    });
  });

  it("lints React-style JSX files", () => {
    reactTester.run("baseline-js/use-baseline (react jsx)", rule, {
      valid: [
        {
          filename: "Component.jsx",
          code: "const App = () => <div>{foo ?? 'ok'}</div>;",
          options: [{ available: "widely" }],
        },
      ],
      invalid: [
        {
          filename: "Component.jsx",
          code: "const App = () => <div>{Temporal.Now.instant()}</div>;",
          options: [{ available: reportingPolicyFor("temporal") }],
          errors: [{ message: /temporal/i }],
        },
      ],
    });
  });
});
