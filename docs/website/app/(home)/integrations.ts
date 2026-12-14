const eslintSetup = {
  packages: "eslint eslint-plugin-baseline-js",
  filename: "eslint.config.mjs",
  lang: "javascript",
  config: `import baseline from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baseline } },
  baseline.configs.recommended({ available: "widely" }),
];`,
} as const;

export const integrations = [
  {
    id: "eslint",
    logo: "/logos/ecosystem/eslint.svg",
    name: "ESLint",
    ...eslintSetup,
    run: "eslint .",
    note: "Use the recommended flat config. For checks that need type information, add the TypeScript preset.",
    guide: "/docs",
  },
  {
    id: "oxlint",
    logo: "/logos/ecosystem/oxlint.svg",
    name: "Oxlint",
    packages: "oxlint eslint eslint-plugin-baseline-js",
    filename: ".oxlintrc.json",
    lang: "json",
    run: "oxlint .",
    note: "Load the rule as an Oxlint JavaScript plugin. This API is in alpha and lacks the type information needed for instance checks.",
    guide: "/docs/oxlint",
    config: `{
  "jsPlugins": ["eslint-plugin-baseline-js"],
  "rules": {
    "baseline-js/use-baseline": ["warn", {
      "available": "widely",
      "includeWebApis": { "preset": "auto" },
      "includeJsBuiltins": { "preset": "auto" }
    }]
  }
}`,
  },
  {
    id: "vite-plus",
    logo: "/logos/ecosystem/viteplus.svg",
    name: "Vite+",
    packages: "vite-plus eslint eslint-plugin-baseline-js",
    filename: "vite.config.ts",
    lang: "typescript",
    run: "vp lint .",
    note: "Vite+ runs Oxlint. Register the rule under lint in your Vite+ config. This plugin can’t use type information in Oxlint.",
    guide: "https://viteplus.dev/guide/lint#js-plugins",
    config: `import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    jsPlugins: ["eslint-plugin-baseline-js"],
    rules: {
      "baseline-js/use-baseline": ["warn", {
        available: "widely",
        includeWebApis: { preset: "auto" },
        includeJsBuiltins: { preset: "auto" },
      }],
    },
  },
});`,
  },
  {
    ...eslintSetup,
    id: "bun",
    logo: "/logos/ecosystem/bun.svg",
    name: "Bun",
    run: "bunx --bun eslint .",
    note: "Run ESLint with Bun. The --bun flag tells bunx to use the Bun runtime.",
    guide: "https://bun.com/docs/pm/bunx#shebangs",
  },
] as const;
