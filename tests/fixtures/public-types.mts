import type { ESLint, Linter } from "eslint";
import { defineConfig } from "eslint/config";
import baselineJs, { BASELINE } from "eslint-plugin-baseline-js";

export const plugins = { "baseline-js": baselineJs } satisfies Record<string, ESLint.Plugin>;
const languageOptions = { parserOptions: { projectService: true } };
export const recommended = baselineJs.configs.recommended({
  available: BASELINE.WIDELY,
  level: "warn",
});

export const configArray: Linter.Config[] = [
  { plugins },
  ...baselineJs.configs.baseline({ available: 2020 }),
  recommended,
  { ...recommended, files: [...recommended.files, "**/*.vue"] },
  {
    ...baselineJs.configs["recommended-ts"]({ baseline: "newly", env: "browser" }),
    languageOptions,
  },
];

export default defineConfig(
  { plugins },
  baselineJs.configs.baseline(),
  baselineJs.configs.recommended(),
  baselineJs.configs["recommended-ts"](),
  { plugins, extends: ["baseline-js/recommended", baselineJs.configs["recommended-ts"]] },
);

// @ts-expect-error A target is "widely", "newly", or a year.
baselineJs.configs.baseline({ available: "limited" });
// @ts-expect-error A severity is "error" or "warn".
baselineJs.configs.recommended({ level: "off" });
