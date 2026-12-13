export const MAX_SOURCE_BYTES = 8 * 1024;
export const MIN_BASELINE_YEAR = 1995;
export const MAX_BASELINE_YEAR = 2100;
export const DEFAULT_BASELINE_YEAR = 2020;

export type BaselineTarget = "widely" | "newly" | number;
export type PlaygroundLanguage = "js" | "ts";

export type LintDiagnostic = {
  line: number;
  column: number;
  endLine: number | null;
  endColumn: number | null;
  message: string;
  severity: 1 | 2;
  kind: "baseline" | "syntax";
};

export type EditorDiagnostic = LintDiagnostic & {
  explanation: string;
  label: string;
};

export type PlaygroundStatus = "ready" | "checking" | "clean" | "issues" | "unavailable";

export const baselineAvailability = {
  limited: "Limited availability",
  newly: "Newly available",
  widely: "Widely available",
} as const;

export type FeatureCompatibility = {
  name: string;
  status: keyof typeof baselineAvailability;
  reference: string;
  baselineYear: number | null;
  reason: string;
  browsers: ReadonlyArray<{ name: string; logo: string; version: string | null }>;
};

export type PlaygroundSample = {
  code: string;
  compatibility: FeatureCompatibility;
};

export type PlaygroundExample = PlaygroundSample & {
  id: string;
  label: string;
  filename: `${string}.${PlaygroundLanguage}`;
  language: PlaygroundLanguage;
  alternative: PlaygroundSample | null;
};

export function presentDiagnostic(
  diagnostic: LintDiagnostic,
  example: PlaygroundExample | undefined,
  code: string,
  target: BaselineTarget,
): EditorDiagnostic {
  if (diagnostic.kind === "syntax") {
    return { ...diagnostic, explanation: diagnostic.message, label: "Syntax error" };
  }

  const subject = /^'([^'\r\n]+)'/.exec(diagnostic.message)?.[1];
  const year = /\bIts Baseline year is (\d{4})\./.exec(diagnostic.message)?.[1];
  const checkout = example?.id === "url-parse" && code === example.code && subject === "URL.parse";
  const timestamp =
    example?.id === "temporal" && code === example.code && subject === "Temporal.Now";
  const stockCheck =
    example?.id === "set-difference" &&
    code === example.code &&
    diagnostic.message.startsWith("The 'difference' member of Set instances ");

  let explanation: string;
  if (checkout) {
    explanation = "Safari 17.6 doesn't support URL.parse(), so checkout won't open.";
    if (year) explanation += ` All major browsers added support by ${year}.`;
  } else if (timestamp) {
    explanation = "This code can't get the current time in browsers without Temporal.Now.";
  } else if (stockCheck) {
    explanation = "The stock check fails in browsers without Set.prototype.difference().";
  } else if (subject && typeof target === "number" && year) {
    explanation = `${subject} reached all major browsers in ${year}. Your target is ${target}.`;
  } else {
    explanation = subject
      ? `Some browsers may not support ${subject}.`
      : "This feature may not work in some browsers.";
  }

  return {
    ...diagnostic,
    explanation,
    label: checkout
      ? "Needs Safari 18"
      : stockCheck
        ? "Needs newer browsers"
        : "Browser support issue",
  };
}

export function isBaselineYear(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_BASELINE_YEAR && value <= MAX_BASELINE_YEAR;
}

export function isReleaseVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 100 &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
      value,
    )
  );
}
