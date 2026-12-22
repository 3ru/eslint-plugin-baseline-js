// JavaScript syntax and some built-ins, with the rule configured directly.
// To check Web APIs and more built-ins too, start with flat-recommended.eslint.config.mjs.

import baselineJs, { BASELINE } from "eslint-plugin-baseline-js";

export default [
  {
    files: ["**/*.{js,mjs,cjs}"],
    plugins: { "baseline-js": baselineJs },
    rules: {
      // Also accepts BASELINE.NEWLY or a year such as 2022.
      "baseline-js/use-baseline": ["error", { available: BASELINE.WIDELY }],
    },
  },
];
