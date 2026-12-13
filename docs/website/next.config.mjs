import { createMDX } from "fumadocs-mdx/next";

const enginePackages = [
  "@eslint-community/eslint-utils",
  "@eslint-community/regexpp",
  "@eslint/config-array",
  "@eslint/object-schema",
  "@eslint/plugin-kit",
  "@isaacs/nonrecursive-glob-match",
  "acorn",
  "acorn-jsx",
  "ajv",
  "balanced-match",
  "brace-expansion",
  "debug",
  "esbuild",
  "escape-string-regexp",
  "eslint",
  "eslint-plugin-es-x",
  "eslint-scope",
  "eslint-type-tracer",
  "eslint-visitor-keys",
  "espree",
  "esquery",
  "esrecurse",
  "estraverse",
  "esutils",
  "fast-deep-equal",
  "fast-json-stable-stringify",
  "ignore",
  "json-schema-traverse",
  "levn",
  "minimatch",
  "ms",
  "natural-compare",
  "path-browserify",
  "prelude-ls",
  "process",
  "type-check",
  "uri-js",
  "@esbuild/*",
];

const engineSources = enginePackages.flatMap((name) => [
  `./node_modules/${name}/**/*`,
  `./node_modules/.pnpm/${name.replace("/", "+")}@*/node_modules/${name}/**/*`,
]);

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  turbopack: { root: process.cwd() },
  serverExternalPackages: ["typescript", "esbuild", "eslint", "eslint-plugin-es-x", "web-features"],
  outputFileTracingIncludes: { "/api/playground-worker": engineSources },
};

export default createMDX()(config);
