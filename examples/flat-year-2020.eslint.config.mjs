// Report features that became Baseline after 2020, and features with Limited availability.
// Configure the rule directly to use options that the presets do not take, such as ignoreFeatures.

import baselineJs from "eslint-plugin-baseline-js";

export default [
  {
    files: ["**/*.{js,mjs,cjs}"],
    plugins: { "baseline-js": baselineJs },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        {
          available: 2020,
          includeWebApis: { preset: "auto" },
          includeJsBuiltins: { preset: "auto" },
          // Features that this project polyfills. Each entry is the Feature ID or the Compat key
          // from a report, or a pattern between slashes that matches several IDs.
          ignoreFeatures: ["promise-withresolvers", "/^intl-/"],
        },
      ],
    },
  },
];
