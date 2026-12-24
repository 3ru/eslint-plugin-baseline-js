import type { Linter } from "eslint";

/** Puts the reported code between « and ». The code has one line. */
export function markReports(
  code: string,
  messages: readonly Pick<Linter.LintMessage, "column" | "endColumn">[],
): string {
  return [...messages]
    .sort((a, b) => b.column - a.column)
    .reduce((text, { column, endColumn = column }) => {
      const [start, end] = [column - 1, endColumn - 1];
      return `${text.slice(0, start)}«${text.slice(start, end)}»${text.slice(end)}`;
    }, code);
}

export function withoutMarks(code: string): string {
  return code.replace(/[«»]/g, "");
}
