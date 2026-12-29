import { describe, expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";
import { markReports, withoutMarks } from "./utils/marks";
import {
  compatYearPolicyMessage,
  reportingPolicyFor,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const cases = [
  {
    featureId: "iterator-methods",
    key: "Iterator.Iterator",
    subject: "'Iterator'",
    uses: ["class Rows extends Iterator {}", "(class extends globalThis.Iterator {});"],
    lookalikes: [
      "class Iterator {} class Rows extends Iterator {}",
      "class Rows extends shapes.Iterator {}",
      "class Iterator extends Object {}",
    ],
  },
  {
    featureId: "promise-any",
    key: "AggregateError.AggregateError",
    subject: "'AggregateError'",
    uses: ["new AggregateError([]);", "class Failures extends AggregateError {}"],
    lookalikes: ["function fail(AggregateError) { return new AggregateError([]); }"],
  },
  {
    featureId: "float16array",
    key: "Float16Array",
    subject: "'Float16Array.from'",
    uses: ["Float16Array.from([1]);"],
    lookalikes: ["const Float16Array = Array; Float16Array.from([1]);"],
  },
  {
    featureId: "array-from",
    key: "TypedArray.from",
    subject: "'Uint8Array.from'",
    uses: ["Uint8Array.from([1]);", "window.Uint8Array['from']([1]);"],
    lookalikes: ["Bytes.from([1]);", "function read(Uint8Array) { Uint8Array.from([1]); }"],
  },
  {
    featureId: "proxy-reflect",
    key: "Proxy.handler.getPrototypeOf",
    subject: "new Proxy(..., { getPrototypeOf: ... })",
    uses: ["new Proxy({}, { getPrototypeOf() { return null; } });"],
    lookalikes: [
      "new Proxy({ getPrototypeOf() { return null; } }, {});",
      "new Proxy({}, { getPrototypeOf: undefined });",
    ],
  },
  {
    featureId: "error-cause",
    key: "Error.Error.options_cause_parameter",
    subject: "new Error(..., { cause: ... })",
    uses: [
      'new Error("failed", { cause: error });',
      'new Error("failed", { cause: undefined });',
      'new Error("failed", { cause: error, ...details });',
    ],
    lookalikes: [
      'new Error("failed", { reason: error });',
      'new Error("failed", details);',
      'function local(Error) { new Error("failed", { cause: 1 }); }',
    ],
  },
  {
    featureId: "intl",
    key: "Intl.NumberFormat.NumberFormat.options_parameter.options_notation_parameter",
    subject: "new Intl.NumberFormat(..., { notation: ... })",
    uses: [
      'new Intl.NumberFormat("en", { notation: "compact" });',
      'new globalThis.Intl["NumberFormat"]("en", { notation: "compact" });',
      'new Intl.NumberFormat("en", { notation: read() });',
      'new Intl.NumberFormat("en", { notation: undefined, notation: "compact" });',
      'new Intl.NumberFormat("en", { ...{ notation: "compact" } });',
      'new Intl.NumberFormat("en", { notation: "compact", ...style });',
      'new Intl.NumberFormat("en", { get notation() { return "compact"; }, set notation(v) {} });',
      'new Intl.NumberFormat("en", { set notation(v) {}, get notation() { return "compact"; } });',
    ],
    lookalikes: [
      'new Intl.NumberFormat("en", { notation: undefined });',
      'new Intl.NumberFormat("en", { notation: void 0 });',
      'new Intl.NumberFormat("en", { notation: "compact", notation: undefined });',
      'new Intl.NumberFormat("en", { notation: "compact", ...{ notation: undefined } });',
      'new Intl.NumberFormat("en", { set notation(v) {} });',
      'new Intl.NumberFormat("en", { notation: "compact", set notation(v) {} });',
      'new Intl.NumberFormat("en", { notation: "compact", ...{ set notation(v) {} } });',
      'new Intl.NumberFormat("en", { ...{ notation: "compact" }, ["notation"]: undefined });',
      'new Intl.NumberFormat("en", { style: "percent" });',
      'new NumberFormat("en", { notation: "compact" });',
      'function local(Intl) { new Intl.NumberFormat("en", { notation: "compact" }); }',
    ],
  },
  {
    featureId: "intl",
    key: "Intl.DateTimeFormat.DateTimeFormat.options_parameter.options_timeZoneName_parameter.extended_values",
    subject:
      'new Intl.DateTimeFormat(..., { timeZoneName: "shortOffset" | "longOffset" | "shortGeneric" | "longGeneric" })',
    uses: [
      'new Intl.DateTimeFormat("en", { timeZoneName: "shortOffset" });',
      'new Intl.DateTimeFormat("en", { timeZoneName: "longGeneric" });',
    ],
    lookalikes: ['new Intl.DateTimeFormat("en", { timeZoneName: "short" });'],
  },
  {
    featureId: "intl",
    key: "Intl.NumberFormat.NumberFormat.options_parameter.options_signDisplay_parameter.negative",
    subject: 'new Intl.NumberFormat(..., { signDisplay: "negative" })',
    uses: ['new Intl.NumberFormat("en", { signDisplay: "negative" });'],
    lookalikes: ['new Intl.NumberFormat("en", { signDisplay: "always" });'],
  },
  {
    featureId: "intl",
    key: "Intl.NumberFormat.NumberFormat.options_parameter.options_useGrouping_parameter.string_values",
    subject: 'new Intl.NumberFormat(..., { useGrouping: "always" | "auto" | "min2" })',
    uses: ['new Intl.NumberFormat("en", { useGrouping: "min2" });'],
    lookalikes: ['new Intl.NumberFormat("en", { useGrouping: true });'],
  },
  {
    featureId: "intl-duration-format",
    key: "Intl.DurationFormat.DurationFormat",
    subject: "'Intl.DurationFormat'",
    uses: [
      'new Intl.DurationFormat("en");',
      "class Clock extends Intl.DurationFormat {}",
      "(class extends globalThis.Intl.DurationFormat {});",
    ],
    lookalikes: [
      "class Clock extends DurationFormat {}",
      "function local(Intl) { return class extends Intl.DurationFormat {}; }",
      "class DurationFormat {}",
    ],
  },
  {
    featureId: "typed-arrays",
    key: "Uint8Array.Uint8Array.constructor_without_parameters",
    subject: "new Uint8Array()",
    uses: ["new Uint8Array();", "new window.Uint8Array;"],
    lookalikes: [
      "new Uint8Array(1);",
      "new Uint8Array(...sizes);",
      "class Bytes extends Uint8Array {}",
      "function local(Uint8Array) { new Uint8Array(); }",
    ],
  },
  {
    featureId: "intl-duration-format",
    key: "Intl.DurationFormat.supportedLocalesOf",
    subject: "'Intl.DurationFormat.supportedLocalesOf'",
    uses: ['Intl.DurationFormat.supportedLocalesOf("en");'],
    lookalikes: [
      'DurationFormat.supportedLocalesOf("en");',
      'const Intl = formats; Intl.DurationFormat.supportedLocalesOf("en");',
    ],
  },
  {
    featureId: "regexp-static-properties",
    key: "RegExp.n",
    subject: "'RegExp.$1'",
    uses: ["void RegExp.$1;", "void window.RegExp['$1'];"],
    lookalikes: ["void matches.$1;", "function read(RegExp) { return RegExp.$1; }"],
  },
  {
    featureId: "regexp-static-properties",
    key: "RegExp.lastMatch",
    subject: "'RegExp.$&'",
    uses: ['void RegExp["$&"];'],
    lookalikes: ['void matches["$&"];', 'void RegExp["&"];'],
  },
];

describe("built-in constructors and static members", () => {
  it.each(cases)("reports $key on the global only", async (example) => {
    const { featureId, subject, uses, lookalikes } = example;
    const compatKey = `javascript.builtins.${example.key}`;
    const available = reportingPolicyForCompat(featureId, compatKey);
    const report = compatYearPolicyMessage(featureId, compatKey, available, subject);
    const count = async (code: string) => {
      const messages = await lintWithBaseline(
        code,
        available,
        { sourceType: "module" },
        { includeJsBuiltins: { preset: "safe" } },
      );
      return messages.filter((message) => message === report).length;
    };

    for (const code of uses) expect(await count(code), code).toBe(1);
    for (const code of lookalikes) expect(await count(code), code).toBe(0);
  });

  it("reads the value of an option behind a type assertion", async () => {
    const compatKey =
      "javascript.builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_notation_parameter";
    const messages = await lintTypedSource(
      [
        `new Intl.NumberFormat("en", { notation: "compact" as const });`,
        `new Intl.NumberFormat("en", { notation: undefined as never });`,
      ].join("\n"),
      {
        available: reportingPolicyForCompat("intl", compatKey),
        includeJsBuiltins: { preset: "safe", only: ["intl"] },
      },
    );
    expect(
      messages.flatMap(({ line, message }) => (message.includes("{ notation: ... }") ? line : [])),
    ).toEqual([1]);
  });

  it("does not report a superclass in a TypeScript declaration", async () => {
    const code = [
      "declare class Declared extends Iterator<number> { next(): IteratorResult<number>; }",
      "abstract class Rows extends Iterator<number> {}",
      "void (0 as unknown as Declared | Rows);",
    ].join("\n");
    const messages = await lintTypedSource(code, {
      available: reportingPolicyForCompat(
        "iterator-methods",
        "javascript.builtins.Iterator.Iterator",
      ),
      includeJsBuiltins: { preset: "type-aware", only: ["iterator-methods"] },
    });
    expect(
      messages.flatMap(({ line, message }) => (message.startsWith("'Iterator' ") ? line : [])),
    ).toEqual([2]);
  });
});

describe("time zones of date methods", () => {
  it.each(["toLocaleString", "toLocaleDateString", "toLocaleTimeString"])(
    "reports the timeZone option of %s",
    async (method) => {
      const compatKey = `javascript.builtins.Date.${method}.iana_time_zone_names`;
      const messages = await lintTypedSource(
        [
          `new Date().${method}("en", { timeZone: "Asia/Tokyo" });`,
          `new Date().${method}("en", { month: "long" });`,
          `new Date().${method}("en", { timeZone: undefined });`,
          `const local = { ${method}: (...values: unknown[]) => values };`,
          `local.${method}("en", { timeZone: "Asia/Tokyo" });`,
        ].join("\n"),
        {
          available: reportingPolicyForCompat("intl", compatKey),
          includeJsBuiltins: { preset: "type-aware", only: ["intl"] },
        },
      );
      expect(
        messages.flatMap(({ line, message }) =>
          message.endsWith("Feature ID: intl.") ? line : [],
        ),
      ).toEqual([1]);
    },
  );
});

describe("Temporal", () => {
  /** The code of each Temporal report, as «code» in the source. */
  async function mark(code: string, preset: "safe" | "type-aware") {
    const messages = await lintTypedSource(code, {
      available: reportingPolicyFor("temporal"),
      includeJsBuiltins: { preset, only: ["temporal"] },
    });
    return markReports(
      code,
      messages.filter(({ message }) => message.endsWith("Feature ID: temporal.")),
    );
  }

  it.each([
    "Temporal.«Now».instant();",
    'Temporal[«"Now"»].timeZoneId();',
    "«Temporal».Duration.from({ days: 1 });",
    "«Temporal».PlainDate;",
    "«Temporal».Duration.prototype.add;",
    "new Temporal.«Instant»(0n);",
    "new window.Temporal.«Duration»();",
    "class Span extends «Temporal».Duration {}",
    "(class extends «globalThis.Temporal».Duration {});",
    "const Temporal = { Now: { instant: () => 0 } }; Temporal.Now.instant();",
    "class Duration { days = 1 } class Span extends Duration {} new Span().days;",
  ])("has one report for each use: %s", async (expected) => {
    const code = withoutMarks(expected);
    expect(await mark(code, "safe")).toBe(expected);
    expect(await mark(code, "type-aware")).toBe(expected);
  });

  it("reports members of its values in code that does not name it", async () => {
    const expected = "new Date().«toTemporalInstant»().«epochMilliseconds»;";
    const code = withoutMarks(expected);
    expect(await mark(code, "type-aware")).toBe(expected);
    expect(await mark(code, "safe")).toBe(code);
  });
});

describe("typed array members", () => {
  it.each([
    ["float16array", "Float16Array.«from»([1]);"],
    ["float16array", "Float16Array.«of»(1);"],
    ["bigint64array", "«BigInt64Array».from([1n]);"],
    ["bigint64array", "«BigUint64Array».of(1n);"],
    ["array-from", "Uint8Array.«from»([1]);"],
    ["array-of", "Float32Array.«of»(1);"],
  ])("reports an inherited static method once, as %s: %s", async (featureId, use) => {
    const code = withoutMarks(use);
    const messages = await lintTypedSource(code, {
      available: reportingPolicyFor("array-from", "array-of", "bigint64array", "float16array"),
      includeJsBuiltins: { preset: "safe" },
    });
    const reports = messages.filter(({ message }) =>
      /ID: (array-from|array-of|bigint64array|float16array)\.$/.test(message),
    );
    expect(
      reports.map(({ column, endColumn, message }) => [
        column,
        endColumn,
        message.split("ID: ")[1],
      ]),
    ).toEqual([[use.indexOf("«") + 1, use.indexOf("»"), `${featureId}.`]]);
  });

  it("does not report a method that a subclass defines", async () => {
    const compatKey = "javascript.builtins.TypedArray.at";
    const messages = await lintTypedSource(
      [
        "class Bytes extends Uint8Array { override at(index: number) { return index; } }",
        "new Bytes(1).at(0);",
        "new Uint8Array(1).at(0);",
        "class Plain extends Uint8Array {}",
        "new Plain(1).at(0);",
      ].join("\n"),
      {
        available: reportingPolicyForCompat("array-at", compatKey),
        includeJsBuiltins: { preset: "type-aware", only: ["array-at"] },
      },
    );
    expect(
      messages.flatMap(({ line, message }) =>
        message.endsWith("Feature ID: array-at.") ? line : [],
      ),
    ).toEqual([3, 5]);
  });
});
