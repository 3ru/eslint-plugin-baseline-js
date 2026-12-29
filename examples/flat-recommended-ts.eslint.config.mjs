// Syntax, built-ins, and Web APIs in TypeScript files, including instance methods.
// Install @typescript-eslint/parser and typescript@^6 for this configuration.

import tsParser from "@typescript-eslint/parser";
import baselineJs, { BASELINE } from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baselineJs } },

  // The preset selects .ts, .tsx, .mts, and .cts files.
  // The parser gives the rule its type information. Each file must belong to a tsconfig.json.
  {
    ...baselineJs.configs["recommended-ts"]({ available: BASELINE.WIDELY, level: "error" }),
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
