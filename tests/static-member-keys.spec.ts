import { promises as fs } from "node:fs";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";
import { makeRuleTester, useBaselineRule } from "./utils/ruleRunner";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

describe("static member keys", () => {
  it("reports fixed keys on native globals in JavaScript", () => {
    const tester = makeRuleTester({ sourceType: "script" });
    const options = [
      {
        available: 2020,
        includeWebApis: { preset: "safe", only: ["url", "webgpu"] },
        includeJsBuiltins: { preset: "safe", only: ["float16array"] },
        ignoreFeatures: ["with"],
      },
    ];
    tester.run("baseline-js/use-baseline", useBaselineRule, {
      valid: [
        "const key = 'parse'; typeof URL[key];",
        "URL[key]('/'); const key = 'parse';",
        "const key = URL[key]('/')?.href ?? 'parse';",
        "read(); const key = 'parse'; function read() { URL[key]('/'); }",
        "const key = 'parse'; { const key = 'toString'; URL[key]('/'); }",
        "function read(URL) { const key = 'parse'; return URL[key]('/'); }",
        "let key = 'parse'; key = 'toString'; URL[key]('/');",
        "switch (1) { case 0: const key = 'parse'; break; case 1: URL[key]('/'); }",
        "const key = 'parse'; with ({ key: 'toString' }) { URL[key]('/'); }",
        "const key = 'parse'; with ({ key: 'toString' }) { with ({ value: URL[key]('/') }) {} }",
        "const key = 'Float16Array'; const self = { Float16Array: class {} }; new self[key](4);",
        "const key = 'URL'; const window = { URL: { parse() {} } }; window[key].parse('/');",
        "with ({ URL: { parse() {} } }) { const key = 'parse'; URL[key]('/'); }",
        "with ({ URL: { parse() {} } }) { URL[`parse`]('/'); }",
      ].map((code) => ({ code, options })),
      invalid: [
        {
          code: "const key = 'Float16Array'; new self[key](4);",
          options,
          errors: [{ message: /Feature ID: float16array\./ }],
        },
        {
          code: "const key = 'parse'; run(URL[key]);",
          options,
          errors: [{ message: /Feature ID: url\./ }],
        },
        {
          code: "const key = 'URL'; window[key].parse('/');",
          options,
          errors: [{ message: /Feature ID: url\./ }],
        },
        {
          code: "const key = 'parse'; with ({ result: URL[key]('/') }) {}",
          options,
          errors: [{ message: /Feature ID: url\./ }],
        },
        {
          code: "const key = 'parse';\n{ self.URL[key]('https://example.com'); }",
          options,
          errors: [{ message: /Feature ID: url\./, line: 2, column: 12, endColumn: 15 }],
        },
        {
          code: "navigator[`g\\u0070u`];",
          options,
          errors: [{ message: /Feature ID: webgpu\./, line: 1, column: 11, endColumn: 21 }],
        },
        {
          code: "const key = `p\\u0061rse`; URL[key]('/');",
          options,
          errors: [{ message: /Feature ID: url\./ }],
        },
      ],
    });
  });

  it("uses fixed keys for typed calls and keeps symbol and copy behavior", async () => {
    const fixture = await createTypedFixture(
      [
        "declare const gl: WebGL2RenderingContext;",
        "const names = 'getSupportedExtensions';",
        "gl[names]()?.[`includes`]('EXT_color_buffer_float');",
        "declare const stream: ReadableStream & { '@@asyncIterator'?: () => void };",
        "const stringKey = '@@asyncIterator';",
        "stream[stringKey];",
        "stream[Symbol.asyncIterator];",
        "declare global { interface PerformanceNavigationTiming { readonly activationStart: number } }",
        "declare const timing: PerformanceNavigationTiming;",
        "const member = 'activationStart';",
        "const assign = 'assign';",
        "timing[member];",
        "Object[assign]({}, timing)[member];",
      ].join("\n"),
      { target: "ESNext", lib: ["ESNext", "DOM", "DOM.AsyncIterable"] },
    );
    try {
      const messages = await lintTypedFixture(fixture, {
        available: 2020,
        includeWebApis: {
          preset: "type-aware",
          only: ["ext-color-buffer-float", "async-iterable-streams", "speculation-rules"],
        },
        includeJsBuiltins: false,
      });
      expect(
        messages.map(({ line, message }) => [line, message.match(/Feature ID: ([\w-]+)\./)?.[1]]),
      ).toEqual([
        [3, "ext-color-buffer-float"],
        [7, "async-iterable-streams"],
        [12, "speculation-rules"],
      ]);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe("globals and static methods", () => {
  it.each([
    ["array-group", "const group = Object.«groupBy»; run(group);"],
    ["array-group", "const group = Object.groupBy; «group»(list, key); «group»(rows, key);"],
    ["array-group", "const { groupBy } = Object; run(() => «groupBy»(list, key));"],
    ["array-group", "const { groupBy } = Object; const group = groupBy; «group»(list, key);"],
    ["array-group", "const group = Object.«groupBy»; const other = group; run(other);"],
    ["array-group", "let group = Object.«groupBy»; group(list, key);"],
    ["array-group", "Object.«groupBy»(list, key); Object.«groupBy».call(Object, list, key);"],
    ["array-group", "const O = Object; run(O.«groupBy»);"],
    ["promise-withresolvers", "const { «withResolvers»: defer = later } = Promise; run(defer);"],
    ["promise-withresolvers", "if (Promise.«withResolvers») Promise.«withResolvers»();"],
    ["promise-withresolvers", "Promise.«withResolvers» ??= later;"],
    ["regexp-escape", "words.map(RegExp.«escape»);"],
    ["url-canparse", "let check; ({ «canParse»: check } = URL); links.filter(URL.«canParse»);"],
    ["array-group", "typeof Object.groupBy === 'function'; delete Object.groupBy;"],
    ["array-group", "delete Object.groupBy; run(Object.groupBy); Object.groupBy(list, key);"],
    ["array-group", "delete Object.groupBy; const { groupBy } = Object;"],
    [
      "promise-try",
      "delete globalThis.Promise; self.Promise ??= { try: f => f() }; Promise.try(fn);",
    ],
    ["promise-try", "if (mock) delete window.Promise; Promise.«try»(fn);"],
    ["promise-try", "const P = Promise; delete window.Promise; P.«try»(fn);"],
    [
      "promise-try",
      "const P = Promise; delete window.Promise; self.Promise = P; Promise.«try»(fn);",
    ],
    ["url-canparse", "Reflect.deleteProperty(window, 'URL'); URL?.canParse('/');"],
    ["intl-segmenter", "delete Intl.Segmenter; Intl.Segmenter ??= shim; new Intl.Segmenter();"],
    ["intl-segmenter", "if (mock) delete self.Intl; new Intl.«Segmenter»();"],
    [
      "structured-clone",
      "delete window.structuredClone; self.structuredClone ??= x => x; structuredClone(obj);",
    ],
    [
      "structured-clone",
      "Reflect.deleteProperty(globalThis, 'structuredClone'); window.structuredClone?.(obj);",
    ],
    [
      "structured-clone",
      "const clone = structuredClone; delete window.structuredClone; «clone»(obj);",
    ],
    ["structured-clone", "if (mock) delete self.structuredClone; «structuredClone»(obj);"],
    ["structured-clone", "delete other.structuredClone; «structuredClone»(obj);"],
    [
      "dedicated-workers",
      "delete window.Worker; self.Worker ||= class {}; new Worker('worker.js');",
    ],
    ["array-group", "delete groups.groupBy; run(Object.«groupBy»);"],
    ["array-group", "if (old) delete Object.groupBy; run(Object.«groupBy»);"],
    ["array-group", "Object.groupBy = group; Object.groupBy(list, key); run(Object.groupBy);"],
    ["array-group", "const { groupBy } = lodash; list.map(groupBy); run(lodash.groupBy);"],
    ["promise-withresolvers", "function run(Promise) { return Promise.withResolvers; }"],
    ["regexp-escape", "const RegExp = { escape: String }; words.map(RegExp.escape);"],
  ])("[%s] have one report for each use: %s", async (featureId, expected) => {
    const code = withoutMarks(expected);
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: {
        plugins: { "baseline-js": plugin },
        rules: {
          "baseline-js/use-baseline": [
            "error",
            {
              available: reportingPolicyFor(featureId),
              includeWebApis: { preset: "auto", only: [featureId] },
              includeJsBuiltins: { preset: "auto", only: [featureId] },
            },
          ],
        },
      },
    });
    const [{ messages }] = await eslint.lintText(code);
    const reports = messages.filter(({ message }) => message.endsWith(`ID: ${featureId}.`));
    expect(markReports(code, reports)).toBe(expected);
  });
});
