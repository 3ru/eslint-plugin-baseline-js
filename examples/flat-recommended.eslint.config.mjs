// JavaScript syntax, built-ins, and Web APIs.

import baselineJs, { BASELINE } from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baselineJs } },

  // Without options, the preset uses BASELINE.WIDELY and the "error" level.
  baselineJs.configs.recommended({ available: BASELINE.WIDELY, level: "warn" }),

  // The preset also selects .jsx files. ESLint's default parser needs this option to read them.
  {
    files: ["**/*.jsx"],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
];
