import type { Rule } from "eslint";
import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import plugin from "../dist/index.mjs";
import {
  compatYearPolicyMessage,
  reportingPolicyFor,
  reportingPolicyForCompat,
} from "./utils/policy";

const rule = (plugin as unknown as { rules: Record<string, Rule.RuleModule> }).rules[
  "use-baseline"
] as Rule.RuleModule;

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: "module" },
});

// Every case lints under a policy that reports the feature it is about
// whatever that feature's current Baseline status is, so the valid cases prove
// that dynamic arguments and typed-only patterns are never matched and the
// invalid cases prove detection. Errors are matched on the feature id only:
// the message wording depends on the policy and the feature name is data.
const safe = { preset: "safe" } as const;
const errorCause = { available: reportingPolicyFor("error-cause"), includeJsBuiltins: safe };
const resizableBuffers = {
  available: reportingPolicyFor("resizable-buffers"),
  includeJsBuiltins: safe,
};

describe("use-baseline: JS builtins safe arg-based patterns", () => {
  it("detects safe patterns and ignores dynamic ones", () => {
    tester.run("baseline-js/use-baseline (jsbi safe)", rule, {
      valid: [
        {
          code: "const opts={cause:e}; new Error('x', opts);",
          options: [errorCause],
        },
        {
          code: "const opts={maxByteLength:256}; new ArrayBuffer(n, opts);",
          options: [resizableBuffers],
        },
        {
          code: "new SharedArrayBuffer(8, { maxByteLength: 16 });",
          options: [resizableBuffers],
        },
        {
          code: "Iterator.from([1, 2]).join(','); [1, 2].join(','); const custom = { join() {} }; custom.join();",
          options: [
            {
              available: reportingPolicyFor("iterator-join"),
              includeJsBuiltins: { preset: "safe", only: ["iterator-join"] },
            },
          ],
        },
        {
          code: "Iterator.from([1, 2]).includes(1); [1, 2].includes(1); 'ab'.includes('a'); const custom = { includes() {} }; custom.includes();",
          options: [
            {
              available: reportingPolicyFor("iterator-includes"),
              includeJsBuiltins: { preset: "safe", only: ["iterator-includes"] },
            },
          ],
        },
      ],
      invalid: [
        {
          code: "new Error('x', { cause: err });",
          options: [errorCause],
          errors: [{ message: /Feature ID: error-cause\./ }],
        },
        {
          code: "new AggregateError([], 'x', { cause: err });",
          options: [errorCause],
          errors: [{ message: /Feature ID: error-cause\./ }],
        },
        {
          code: "new ArrayBuffer(10, { maxByteLength: 20 });",
          options: [resizableBuffers],
          errors: [{ message: /Feature ID: resizable-buffers\./ }],
        },
        {
          code: "Error.isError({});",
          options: [{ available: reportingPolicyFor("is-error"), includeJsBuiltins: safe }],
          errors: [{ message: /Feature ID: is-error\./ }],
        },
        {
          code: "Uint8Array.fromBase64('');",
          options: [
            { available: reportingPolicyFor("uint8array-base64-hex"), includeJsBuiltins: safe },
          ],
          errors: [{ message: /Feature ID: uint8array-base64-hex\./ }],
        },
        {
          code: "Iterator.zip([[1], [2]]); Iterator.zipKeyed({ a: [1] });",
          options: [
            { available: reportingPolicyFor("iterator-zip-zipkeyed"), includeJsBuiltins: safe },
          ],
          errors: [
            { message: /Feature ID: iterator-zip-zipkeyed\./ },
            { message: /Feature ID: iterator-zip-zipkeyed\./ },
          ],
        },
        {
          code: "new WeakRef({}); new FinalizationRegistry(()=>{});",
          options: [{ available: reportingPolicyFor("weak-references"), includeJsBuiltins: safe }],
          errors: [
            { message: /Feature ID: weak-references\./ },
            { message: /Feature ID: weak-references\./ },
          ],
        },
      ],
    });
  });
});

it("[float16array] reports unshadowed construction", () => {
  const featureId = "float16array";
  const compatKey = "javascript.builtins.Float16Array.Float16Array";
  const available = reportingPolicyForCompat(featureId, compatKey);
  const options = [{ available, includeJsBuiltins: safe }];
  const message = compatYearPolicyMessage(featureId, compatKey, available, "'Float16Array'");

  tester.run("baseline-js/use-baseline (Float16Array)", rule, {
    valid: [
      { code: "class Float16Array {} new Float16Array();", options },
      {
        code: "const globalThis = { Float16Array: class {} }; new globalThis.Float16Array();",
        options,
      },
      { code: "typeof Float16Array; typeof globalThis.Float16Array;", options },
    ],
    invalid: [
      {
        code: "new Float16Array(4);",
        options,
        errors: [{ message, line: 1, column: 5, endLine: 1, endColumn: 17 }],
      },
      {
        code: "new globalThis.Float16Array(4);",
        options,
        errors: [{ message, line: 1, column: 16, endLine: 1, endColumn: 28 }],
      },
    ],
  });
});
