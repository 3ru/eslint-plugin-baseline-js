## Tests

Welcome! A quick note on how tests are organized and how to read them.

- File layout
  - `core.spec.ts`  → scenarios backed by ESLint core rules (e.g., `no-with`, `no-caller`, `no-restricted-*`).
  - `esx.spec.ts`   → scenarios backed by `eslint-plugin-es-x` (newer JS syntax).
  - Web API regression suites:
    - `webapi-generation.spec.ts` checks mappings against explicit expected descriptors.
    - `webapi-safe-corpus.spec.ts` exercises syntax forms for generated safe descriptors.
    - `webapi-dom-corpus.spec.ts` compiles and lints instance-member fixtures against TypeScript DOM and Web Worker declarations.
  - Rule unit tests for our own custom rules live next to the rule implementation, e.g.:
    - `src/rules/no-foo/__tests__/rule.spec.ts`

- Titles and labels in tests
  - We prefix titles with the web‑features feature ID in square brackets, e.g. `[nullish-coalescing]`.

- Tests exercise plugin logic, never a feature's current Baseline status
  - A feature's status (`high = widely`, `low = newly`, `false = limited`) changes as web‑features data is refreshed, so an assertion such as "X is reported under `widely`" breaks or goes vacuous with time.
  - For detection, mapping, shadowing and option-gating cases, lint under `reportingPolicyFor("<id>")` from `tests/utils/policy.ts` (a year policy derived from the feature's own bundled record; Limited features fall back to `LIMITED_ONLY_YEAR`) and assert on the `Feature ID: <id>.` suffix of the message.
  - For the year-policy message format, build the expectation with `yearPolicyMessage("<id>", policy)` so the name and year come from the record.
  - Only discouraged features (which never leave Limited) and widely features asserted as silent may use `"widely"` / `"newly"` literally.

- Running tests locally
  - Generate features (once or whenever web‑features updates):
    - `pnpm gen:features`
  - Run all tests:
    - `pnpm test`
  - Run a single file:
    - `pnpm test tests/core.spec.ts`

## Track typed API detection

Run `pnpm test tests/typed-detection.spec.ts --reporter=default` to see new matches. Each example in [typed-detection.ts](fixtures/typed-detection.ts) runs in a separate module. The suite uses Baseline 2020 so you can compare the same API uses across changes.

- `report` requires the listed feature IDs at the last occurrence of the specified token.
- `silent` rejects any diagnostic on a lookalike.
- `observe` runs the rule and lists matches for review. A missing report here does not fail CI.

Each row represents one use. A use can report more than one feature. The observed cases include computed names, aliases, destructuring, event handlers, options, and types that may describe a custom implementation. Use them to investigate those specific patterns. Overall recall requires a representative sample of real API uses.

A match on an ambiguous input such as `any` can be a false positive. Check the reported range and add a lookalike that must stay silent. Once both parser backends agree, change the confirmed example to `report` and specify its token.

## Check the value behind a typed member

Use [typed-copies.spec.ts](typed-copies.spec.ts) to test a change to copy handling. Keep the runtime value the same and vary the type annotation. Then keep the type the same and change the value. Check the location as well as the feature ID. A call to `bind` can reference a native method even if a later copy drops it.

The copy suite also checks cases where a method can change outside the current expression. These include a setter that intercepts an assignment and a local replacement that survives a later prototype change. Rows marked `observe: true` log differences without failing the test. Check which method runs, then remove the flag once both backends report the expected result.
