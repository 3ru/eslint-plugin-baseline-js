import { Linter } from "eslint";
import { expect } from "vitest";
import plugin from "../../dist/index.mjs";
import { reportingPolicyFor } from "./policy";
import { lintTypedCopyDiagnostics } from "./typed-copy-diagnostics";
import { lintTypedSource } from "./typed-fixture";

/** An element with a method of its own, and the statement that brings the native method back. */
export const element =
  'const element: Element = Object.assign(document.createElement("div"), { getHTML: () => "local" });';
export const restore = 'Reflect.deleteProperty(element, "getHTML");';

/** The lines that a program marks as running the platform's own code. */
export function nativeLines(source: string): number[] {
  return source
    .split("\n")
    .flatMap((line, index) => (line.includes("// native") ? [index + 1] : []));
}

/** The lines of a typed program where the rule reports the native `getHTML`. */
export async function reportedLines(source: string): Promise<number[]> {
  const reports = await lintTypedCopyDiagnostics(source);
  return reports.flatMap(([line, , feature]) => (feature === "gethtml" ? [Number(line)] : []));
}

/** Checks that `getHTML` gets a report on the marked lines of a typed program, and on no other. */
export async function expectNativeCalls(source: string): Promise<void> {
  expect(await reportedLines(source)).toEqual(nativeLines(source));
}

/** The same for the members of one feature. */
export async function expectNativeUses(feature: string, source: string): Promise<void> {
  const only = { preset: "type-aware" as const, only: [feature] };
  const messages = await lintTypedSource(source, {
    available: reportingPolicyFor(feature),
    includeWebApis: only,
    includeJsBuiltins: only,
  });
  const reports = messages.filter(({ message }) => message.includes(`Feature ID: ${feature}.`));
  expect(reports.map(({ line }) => line)).toEqual(nativeLines(source));
}

/** The same for one feature in a file that is linted without types. */
export function expectNativeCallsInScript(feature: string, source: string): void {
  const messages = new Linter().verify(source, {
    plugins: { "baseline-js": plugin as never },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        { available: reportingPolicyFor(feature), includeWebApis: true, includeJsBuiltins: true },
      ],
    },
  });
  const reports = messages.filter(({ message }) => message.includes(`Feature ID: ${feature}.`));
  expect(reports.map(({ line }) => line)).toEqual(nativeLines(source));
}
