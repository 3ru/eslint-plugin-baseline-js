import { promises as fs } from "node:fs";
import { describe, expect, it } from "vitest";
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
        "const key = 'parse'; URL[key];",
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
