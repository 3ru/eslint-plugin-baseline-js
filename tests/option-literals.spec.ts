import { expect, it } from "vitest";
import { reportingPolicyFor, reportingPolicyForCompat } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

it("reads the runtime value of a wrapped option and ignores assertions about an unknown value", async () => {
  const web = [
    "js-modules-workers",
    "canvas-2d-color-management",
    "customized-built-in-elements",
    "ext-srgb",
  ];
  const js = ["resizable-buffers"];
  const source = [
    'new Worker("worker.js", { type: "module" as const });',
    'new Worker("worker.js", { ["type" as const]: ("module" satisfies WorkerType)! });',
    'new Worker("worker.js", { ...({ type: "module" as const } satisfies WorkerOptions) });',
    'new Worker("worker.js", { type: <const>"module" });',
    "declare const input: unknown;",
    'new Worker("worker.js", { type: input as "module" });',
    'new Worker("worker.js", { type: "classic" as "module" });',
    "declare const canvas: HTMLCanvasElement, gl: WebGLRenderingContext;",
    'canvas.getContext("2d" as const, { colorSpace: "display-p3" as const });',
    'canvas.getContext("webgl" as "2d", { colorSpace: "display-p3" });',
    "gl.getExtension(`EXT_sRGB` as const);",
    'gl.getExtension(input as "EXT_sRGB");',
    'document.createElement("button", { is: "x-action" satisfies string });',
    'document.createElement("button", { is: "" as "x-action" });',
    "new ArrayBuffer(1, { maxByteLength: 16 as const });",
    "new ArrayBuffer(1, { maxByteLength: input as number });",
    "new ArrayBuffer(1, { maxByteLength: undefined as never });",
  ].join("\n");
  const reports = await lintTypedSource(source, {
    available: reportingPolicyFor(...web, ...js),
    includeWebApis: { preset: "type-aware", only: web },
    includeJsBuiltins: { preset: "type-aware", only: js },
  });
  const uses = reports.flatMap(({ line, message }) => {
    const id = message.match(/Feature ID: ([\w-]+)\./)?.[1];
    return id && [...web, ...js].includes(id) ? [[line, id]] : [];
  });
  expect(uses).toEqual([
    [1, "js-modules-workers"],
    [2, "js-modules-workers"],
    [3, "js-modules-workers"],
    [4, "js-modules-workers"],
    [9, "canvas-2d-color-management"],
    [11, "ext-srgb"],
    [13, "customized-built-in-elements"],
    [15, "resizable-buffers"],
  ]);
});

it("checks the exact Intl option value after removing TypeScript syntax", async () => {
  const keys = [
    "NumberFormat.NumberFormat.options_parameter.options_signDisplay_parameter.negative",
    "NumberFormat.NumberFormat.options_parameter.options_useGrouping_parameter.string_values",
    "DateTimeFormat.DateTimeFormat.options_parameter.options_timeZoneName_parameter.extended_values",
  ];
  const reports = await lintTypedSource(
    [
      'new Intl.NumberFormat("en", { signDisplay: "negative" as const });',
      'new Intl.NumberFormat("en", { useGrouping: (`min2` as const)! });',
      'new Intl.DateTimeFormat("en", { timeZoneName: "shortOffset" satisfies "shortOffset" });',
      "declare const value: unknown;",
      'new Intl.NumberFormat("en", { signDisplay: value as "negative" });',
      'new Intl.NumberFormat("en", { useGrouping: true as const });',
      'new Intl.DateTimeFormat("en", { timeZoneName: "short" as "shortOffset" });',
    ].join("\n"),
    {
      available: Math.min(
        ...keys.map((k) => reportingPolicyForCompat("intl", `javascript.builtins.Intl.${k}`)),
      ),
      includeJsBuiltins: { preset: "safe", only: ["intl"] },
    },
  );
  expect(
    reports
      .filter(({ message }) => message.endsWith("Feature ID: intl."))
      .map(({ line, message }) => [line, message.match(/\{ (\w+):/)?.[1]]),
  ).toEqual([
    [1, "signDisplay"],
    [2, "useGrouping"],
    [3, "timeZoneName"],
  ]);
});
