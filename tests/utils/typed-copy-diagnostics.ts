import { reportingPolicyFor } from "./policy";
import { lintTypedSource } from "./typed-fixture";

const webApis = ["gethtml", "canvas-2d-color-management"];
const jsBuiltins = ["uint8array-base64-hex", "array-by-copy", "array-at"];

/** Statements that change nothing the tests observe. The result must be the same with each of them. */
export const inertStatements = [
  "",
  "console.log(Object.getPrototypeOf([]));",
  "void ({} instanceof Object);",
  'Reflect.get(Element.prototype, "id");',
  "Object.getOwnPropertyDescriptors(Array.prototype);",
  'Reflect.has(Uint8Array.prototype, "toHex");',
  'structuredClone({ id: "other" });',
];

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
