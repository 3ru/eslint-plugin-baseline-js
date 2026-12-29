# Contributing to eslint-plugin-baseline-js

Thank you for contributing! This project is data‑driven. We take JavaScript feature metadata directly from web‑features and avoid hand‑maintaining feature lists. Please follow the flow below so we keep things simple and consistent.

## Source of truth
- web‑features package data: `node_modules/web-features/data.json`
- We do not hand‑add new feature IDs in this repo. New features enter our flow only when we update the `web-features` dependency.

## How the data flows
1) Update web‑features version (via Dependabot or a manual bump) in this package.
2) Run `pnpm gen:data` to regenerate feature data, descriptors, and API status overrides under `src/baseline/data/`.

Descriptors retain the exact `web-features` compatibility key they detect. Generation selects constructor keys before applying any Baseline policy and removes overlapping manual patterns. `statuses.compat.ts` contains only exact-key Baseline statuses that differ from the feature headline; omitted entries use that headline. Status overrides are atomic, including an explicitly unknown status. Browser support tables are not duplicated in this runtime projection.

Manual patterns live in `scripts/data/manual-descriptors.mjs` and declare their exact compatibility keys. Composite patterns require a reviewed key that represents the detected operation; do not borrow an arbitrary member's status. Generation rejects missing or unowned keys, and the compatibility check validates each selected key against its detection pattern.

The descriptor pipeline remains executable JavaScript on the supported Node versions. `pnpm typecheck` also checks its JSDoc contracts through `tsconfig.scripts.json`, including classifiers and manual mappings. Generated status overrides are checked as TypeScript. The large generated descriptor arrays retain `@ts-nocheck` because the 8,000+ element API array exceeds TypeScript's union complexity limit (TS2590); their producers are checked against the required-key `GeneratedDescriptor` contract and their emitted keys pass compatibility QA.

Built-in keys (`javascript.builtins.*`) are classified against TypeScript's library, which knows whether a member is static or belongs to an instance. TypeScript can lag behind web-features. A key it does not declare gets no generated descriptor and needs a manual row.

## JavaScript key accounting
A feature often groups keys with later dates than its headline. Optional chaining belongs to `object-object`, for example. `pnpm check:mapping` therefore works on keys. For each `javascript.*` key that a Baseline target can exclude, it builds the plugin, lints a use of the key at the last target year that excludes it, and expects a report. For each key it names, do one of these:

- Detect it with a delegate in `src/baseline/mapping/syntax.ts` or a row in `scripts/data/manual-descriptors.mjs`, and add a use and a lookalike to `tests/syntax-keys.spec.ts` or `tests/builtin-constructors.spec.ts`.
- Write a use in `scripts/qa/key-uses.mjs` if the name of the key does not show one.
- Give the reason that the rule does not report it, in `scripts/qa/javascript-keys.mjs`. The coverage page publishes these reasons.

The check also fails when a key with a reason is reported, and when the mapping names a rule that does not exist. `.github/workflows/mapping-drift.yml` can open an issue for each feature with missing keys when you run it by hand.

## What to change (and when)
- Do not manually add new feature IDs anywhere.
- When the key check or an issue names a missing mapping:
  - JS syntax mapping: update `src/baseline/mapping/syntax.ts` to delegate to `eslint-plugin-es-x`, ESLint core or our internal rules as appropriate (prefer delegation), or to `find` the construct in the node types that can hold it. Name the compat key when its status differs from the feature's.
  - Web APIs / JS builtins: most coverage comes from generated descriptors. Only extend detection patterns if the issue demonstrates a gap or a false positive/negative.
- Always add or update tests that reflect the mapping or detection change.

For typed instance checks, the generator matches Web API descriptors against the instance members defined by the pinned `@webref/idl` package. This includes the methods and well-known symbols that Web IDL creates for collections, indexed getters and stringifiers. The generator follows interface inheritance, mixins and partial definitions.

Web IDL also decides whether a key names an operation or an attribute, and whether the interface object has it. A key such as `api.ReadableStream.transferable` or `api.Permissions.permission_camera` labels a behavior and names no member, so it gets no descriptor. Generation fails for any other member that no definition lists. If `@webref/idl` lacks one, add its definition to `scripts/data/supplement.idl` with a link to the source.

## Tests and checks
- Run the full suite with TypeScript 6 using `pnpm test`. CI also runs it with the parser's experimental tsgo backend. To do the same, install the native compiler outside the repository, so that `tsc` and the lockfile do not change:

  ```bash
  mkdir -p /tmp/tsgo
  pnpm --dir /tmp/tsgo add --ignore-scripts @typescript/native@npm:typescript@7.1.2
  NODE_PATH=/tmp/tsgo/node_modules BASELINE_TEST_BACKEND=tsgo pnpm test
  ```

- After building, run `pnpm check:packed-typescript` to install the tarball in a temporary npm project with TypeScript 7. This checks what the plugin's dependencies resolve when they load `typescript` by name. The parser still uses its supported compiler from this checkout. CI runs this check with both parser backends.
- The typed prototype checks use the guard helper from `eslint-plugin-es-x`. Its internal path is why the package is pinned. When updating it, check the playground's import list and runtime versions and run `pnpm test:website` too.
- Type check: `pnpm typecheck`
- Type-check the test suite with `pnpm build` followed by `pnpm exec tsc -p tsconfig.tests.json`. Some integration tests import the built plugin. The benchmark tests have a separate configuration covered by `pnpm typecheck`.
- Format check (Biome): `pnpm format:check`
- Descriptor and compat-key consistency: `pnpm check:descriptor-compat`
- Every JavaScript compat key is detected or explained: `pnpm check:mapping`
- Generated data matches the checked-in files: `pnpm check:generated-data`
- Coverage report (for docs): `pnpm gen:coverage`
- Linter compatibility checks use a separate development package. See [conformance/README.md](../conformance/README.md) for npm-release measurements and local checkout diagnostics. The weekly and manual workflow measures both pinned and latest toolchains. These checks are separate from `pnpm test` and `pnpm typecheck`.

## Scope
- Primary scope: JavaScript language features (every feature with a `javascript.*` key).
- Also supported: Web APIs (`api.*`) and JavaScript built‑ins (`javascript.*`) via generated descriptors.
- Umbrella features (e.g., `functions`, `object-object`) are reported through the keys that they group.

Thanks again — by keeping feature data centralized in web‑features and leaning on automation, we avoid manual drift and preserve a clean contributor experience.
