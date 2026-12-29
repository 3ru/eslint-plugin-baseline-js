<div align="center">

# eslint-plugin-baseline-js

![baseline](./docs/website/public/lp.png)

Find JavaScript syntax, built-ins, and Web APIs that the browsers you support may not have yet.
One ESLint rule compares your code with a [Baseline](https://web-platform-dx.github.io/web-features/) target: `widely`, `newly`, or a year.

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![bundle][bundle-src]][bundle-href]
[![JSDocs][jsdocs-src]][jsdocs-href]
[![License][license-src]][license-href]
[![CI](https://github.com/3ru/eslint-plugin-baseline-js/actions/workflows/ci.yml/badge.svg)](https://github.com/3ru/eslint-plugin-baseline-js/actions/workflows/ci.yml)

</div>

> [!NOTE]
> This project hasn’t reached a major release yet, so behavior and options may change. Please feel free to report false negatives/positives and any rough edges as [issues](https://github.com/3ru/eslint-plugin-baseline-js/issues).

## Requirements

- ESLint `>=9.29.0 <11` with flat config.
- Node.js `^20.19.0 || >=22.12.0`.
- TypeScript, only to lint TypeScript files or to run checks that need types. JavaScript projects do not need it.

| TypeScript version | Support |
| --- | --- |
| 6 | Supported. |
| 7 | Install TypeScript 6 beside it for ESLint. See the [TypeScript 7 setup](https://baselinejs.vercel.app/docs/meta/faq#can-i-use-typescript-7). The parser's `tsgo` backend, which reads types from TypeScript 7, is experimental. |
| 5.9 and older | Not supported and not blocked. The rule still reports a newer member of a type that your TypeScript version declares, such as `Map.prototype.getOrInsert()`. It skips the members of a type that is not declared. For example, TypeScript 5.9 does not declare `URLPattern`. |

## Quick Start

The commands use npm. With another package manager, use `pnpm add -D`, `yarn add -D`, or `bun add -D`.

### JavaScript

Install ESLint and the plugin:

```sh
npm install -D eslint eslint-plugin-baseline-js
```

Create `eslint.config.mjs` in your project root:

```js
import baselineJs from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baselineJs } },
  baselineJs.configs.recommended({ available: "widely" }),
];
```

To see a report, save this line as `example.js`:

```js
const year = new Date().getYear();
```

Run ESLint:

```sh
npx eslint .
```

```text
1:14  error  'Date.prototype.getYear' does not meet your Baseline Widely available target. It has Limited availability. Feature ID: date-get-year-set-year
```

### TypeScript

ESLint needs a parser to read TypeScript files. The parser also gives the rule type information, which many checks need.

If your project compiles with TypeScript 7, use the [TypeScript 7 setup](https://baselinejs.vercel.app/docs/meta/faq#can-i-use-typescript-7) instead of this command, which installs TypeScript 6 as `typescript`:

```sh
npm install -D eslint eslint-plugin-baseline-js @typescript-eslint/parser typescript@^6
```

Create `eslint.config.mjs` in your project root:

```js
import tsParser from "@typescript-eslint/parser";
import baselineJs from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baselineJs } },
  baselineJs.configs.recommended({ available: "widely" }),
  {
    ...baselineJs.configs["recommended-ts"]({ available: "widely" }),
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
```

Every TypeScript file you lint must belong to a `tsconfig.json`. If your project has none, create this one:

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "strict": true,
    "noEmit": true
  }
}
```

To see a report that needs types, save this code as `example.ts`:

```ts
const visits = new Map<string, number>();
visits.getOrInsert("/home", 0);
```

Run ESLint:

```sh
npx eslint .
```

```text
2:8  error  The 'getOrInsert' member of Map instances does not meet your Baseline Widely available target. It is Baseline Newly available. Feature ID: getorinsert
```

If ESLint says that a file `was not found by the project service`, see [the FAQ](https://baselinejs.vercel.app/docs/meta/faq#why-was-a-file-not-found-by-the-project-service).

## Presets

| Preset | Files | Checks |
| --- | --- | --- |
| `recommended()` | `.js`, `.cjs`, `.mjs`, `.jsx` | Syntax, built-ins, and Web APIs. |
| `recommended-ts()` | `.ts`, `.tsx`, `.mts`, `.cts` | The same checks, plus those that need types. |
| `baseline()` | The files of both | Syntax and some built-ins. It returns an array, so spread it into your config. |

Each preset accepts `available` (default `"widely"`) and `level` (default `"error"`). Register the plugin under the name `baseline-js`, because the presets refer to that name.

If your TypeScript project only includes `.ts` and `.tsx` files, add `files: ["**/*.{ts,tsx}"]` after spreading `recommended-ts()` in the [TypeScript config](#typescript).

See the [configuration guide](https://baselinejs.vercel.app/docs/config) for details and [`examples/`](https://github.com/3ru/eslint-plugin-baseline-js/tree/main/examples) for complete files.

## Common Configurations

This `eslint.config.mjs` allows features that became Baseline in or before 2022, reports the rest as warnings, and skips tests:

```js
import baselineJs from "eslint-plugin-baseline-js";

export default [
  { plugins: { "baseline-js": baselineJs } },
  baselineJs.configs.recommended({ available: 2022, level: "warn" }),
  {
    files: ["**/*.test.*"],
    rules: { "baseline-js/use-baseline": "off" },
  },
];
```

To allow a single feature, configure the rule directly. Copy the feature ID from the end of the report into `ignoreFeatures`. If the report also names a compat key, copy the key instead, without its period, to allow only that API or syntax. For TypeScript files, see [the FAQ](https://baselinejs.vercel.app/docs/meta/faq#how-do-i-handle-a-false-positive-or-an-exception).

```js
import baselineJs from "eslint-plugin-baseline-js";

export default [
  {
    files: ["**/*.{js,cjs,mjs,jsx}"],
    plugins: { "baseline-js": baselineJs },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        {
          available: "widely",
          includeWebApis: { preset: "auto" },
          includeJsBuiltins: { preset: "auto" },
          ignoreFeatures: ["date-get-year-set-year"],
        },
      ],
    },
  },
];
```

## What Gets Reported?

The rule compares the features it recognizes in your source with your browser Baseline target. With Web API checks enabled, a guarded read such as `entry.activationStart ?? 0` can still produce a warning. The fallback determines what happens in browsers that lack the API.

| Baseline setting | Reports when...                     |
| ---------------- | ----------------------------------- |
| `"widely"`       | the feature is Newly available or has Limited availability |
| `"newly"`        | the feature has Limited availability |
| `year` (number)  | the feature has Limited availability or entered Baseline after `year` |


### Demo

For type-level checks too, pair it with [`typescript-baseline-lib`](https://github.com/3ru/TypeScript-Baseline-lib-generator), which gives TypeScript a built-in lib selected by Baseline data.
Try the [demo](https://github.com/3ru/baseline-checks-demo) to check JavaScript APIs with TypeScript and ESLint in your editor and CI.
Its [example PR](https://github.com/3ru/baseline-checks-demo/pull/1) changes one line to use `Set.prototype.difference()` and intentionally fails both checks.

<img width="963" height="192" alt="getYear is deprecated" src="https://github.com/user-attachments/assets/e04e4a5c-c104-4945-96d6-889a47b7bcde" />


## How It Works

1. Data → `scripts/data/build-features.mjs`
   - Extracts the minimal JavaScript subset from [`web‑features`](https://github.com/web-platform-dx/web-features) into `src/baseline/data/features.javascript.ts`.
2. Mapping → `src/baseline/mapping/syntax.ts`
   - Maps web‑features IDs to underlying rules (prefer `eslint-plugin-es-x` / ESLint core; custom rules only when necessary).
3. Resolution → `src/baseline/resolve.ts`
   - Classifies “beyond baseline” by bucket (`high/low/false → widely/newly/limited`) or year.
   - Web API and JS builtin checks use the matched API member's own Baseline status from web‑features `status.by_compat_key` when it differs from the feature's, so `URL.parse()` is newer than the `url` feature.

## Coverage

We publish a generated coverage report that lists all JavaScript features from web‑features
and shows which ones are currently mapped by this plugin.

- Report: [docs/coverage.md](docs/coverage.md)
- Regenerate locally: `pnpm gen:coverage`
  - Generator: `scripts/coverage/generate-coverage.mjs`

## Options (rule)

| Option                 | Type                      | Default    | Description |
| ---------------------- | ------------------------- | ---------- | ----------- |
| `available`            | `'widely'`, `'newly'`, or a year | `'widely'` | Baseline target. |
| `baseline`             | Same as `available`       | unset      | Alias of `available`. If you set both, the rule uses `available`. |
| `includeWebApis`       | Boolean or object         | `false`    | Also check Web APIs. See [feature detection](https://baselinejs.vercel.app/docs/config#feature-detection). |
| `includeJsBuiltins`    | Boolean or object         | `false`    | Also check JavaScript built-ins. Takes the same values as `includeWebApis`. |
| `ignoreFeatures`       | `string[]`                | —          | Skip features by ID or by a `/regex/` that matches IDs. An entry can also be the compat key that a report names. |
| `ignoreNodeTypes`      | `string[]`                | —          | Skip every report that points at a node of this type (supports regex `/.../`). |

## Use with [oxlint](https://oxc.rs/)

See [Linter compatibility](https://baselinejs.vercel.app/docs/compatibility) for versioned Baseline check results under ESLint, Oxlint, and Bun.

The plugin runs as an [Oxlint JavaScript plugin](https://oxc.rs/docs/guide/usage/linter/js-plugins). It imports ESLint, so install both:

```sh
npm install -D oxlint eslint eslint-plugin-baseline-js
```

Add the rule to `.oxlintrc.json`:

```jsonc
// .oxlintrc.json
{
  "jsPlugins": ["eslint-plugin-baseline-js"],
  "rules": {
    "baseline-js/use-baseline": [
      "warn",
      {
        "available": "widely",
        "includeWebApis": { "preset": "auto" },
        "includeJsBuiltins": { "preset": "auto" }
      }
    ]
  }
}
```

> [!CAUTION]
> **Oxlint and Bun do not currently expose TypeScript type information through their JavaScript plugin APIs.** Type-aware Baseline checks, such as `Set.prototype.difference()` and `Iterator.prototype.map()`, therefore cannot run in these hosts. Use the [ESLint TypeScript setup](https://baselinejs.vercel.app/docs#add-typescript) to enable these checks.

## Baseline for HTML, CSS, and React

Baseline works best when HTML, CSS, JS, and React all align. For markup, styles, and React, enable the "use-baseline" rules from these ESLint plugins:

- ESLint for CSS: https://github.com/eslint/css
- HTML ESLint (HTML): https://github.com/yeonjuan/html-eslint
- HTML ESLint (React): https://github.com/yeonjuan/html-eslint/tree/main/packages/eslint-plugin-react


## Branding Note (Baseline)

The Baseline name and logos are Google trademarks. Logo assets are licensed under CC BY‑ND 4.0. If you use Baseline logos alongside this plugin, please follow the [official guidelines](https://web-platform-dx.github.io/web-features/name-and-logo-usage-guidelines/) and do not imply sponsorship, affiliation, or endorsement by Google. We embed the official Baseline icons via their published URLs (unmodified).

## License

MIT


[npm-version-src]: https://img.shields.io/npm/v/eslint-plugin-baseline-js?style=flat&colorA=080f12&colorB=1ea446
[npm-version-href]: https://npmjs.com/package/eslint-plugin-baseline-js
[npm-downloads-src]: https://img.shields.io/npm/dm/eslint-plugin-baseline-js?style=flat&colorA=080f12&colorB=1ea446
[npm-downloads-href]: https://npmjs.com/package/eslint-plugin-baseline-js
[bundle-src]: https://img.shields.io/bundlephobia/minzip/eslint-plugin-baseline-js?style=flat&colorA=080f12&colorB=1ea446&label=minzip
[bundle-href]: https://bundlephobia.com/result?p=eslint-plugin-baseline-js
[jsdocs-src]: https://img.shields.io/badge/jsdocs-reference-080f12?style=flat&colorA=080f12&colorB=1ea446
[jsdocs-href]: https://www.jsdocs.io/package/eslint-plugin-baseline-js
[license-src]: https://img.shields.io/github/license/3ru/eslint-plugin-baseline-js.svg?style=flat&colorA=080f12&colorB=1ea446
[license-href]: https://github.com/3ru/eslint-plugin-baseline-js/blob/main/LICENSE
  
---
<sub>Thanks to Anthropic for sponsoring</sub>
