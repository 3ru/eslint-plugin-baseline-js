import { reportingPolicyFor } from "./policy";
import { lintTypedSource } from "./typed-fixture";

const webApis = ["gethtml", "canvas-2d-color-management"];
const jsBuiltins = ["uint8array-base64-hex", "array-by-copy", "array-at"];

export async function lintTypedCopyDiagnostics(source: string) {
  const messages = await lintTypedSource(source, {
    available: reportingPolicyFor(...webApis, ...jsBuiltins),
    includeWebApis: { preset: "type-aware", only: webApis },
    includeJsBuiltins: { preset: "type-aware", only: jsBuiltins },
    ignoreFeatures: ["class-syntax"],
  });
  return messages.map(({ line, column, message }) => [
    line,
    column,
    message.match(/Feature ID: ([\w-]+)\./)?.[1],
  ]);
}
