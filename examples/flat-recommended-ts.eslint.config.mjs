// Syntax, built-ins, and Web APIs in TypeScript files, including instance methods.
// Install @typescript-eslint/parser and typescript@^6 for this configuration.

import tsParser from "@typescript-eslint/parser";
import baselineJs, { BASELINE } from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baselineJs } },

  // The preset selects .ts and .tsx files. The files line adds .mts and .cts.
  // The parser gives the rule its type information. Each file must belong to a tsconfig.json.
  {
    ...baselineJs.configs["recommended-ts"]({ available: BASELINE.WIDELY, level: "error" }),
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
