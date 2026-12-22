import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const pathOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

it.each([
  ["bundler", { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }],
  ["node16", { module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16 }],
])("the built declarations fit ESLint and earlier consumers under %s", (_, resolution) => {
  const consumers = ["fixtures/public-types.mts", "fixtures/released-types.mts"];
  const program = ts.createProgram(consumers.map(pathOf), {
    ...resolution,
    target: ts.ScriptTarget.ES2023,
    lib: ["lib.es2023.d.ts"],
    types: [],
    strict: true,
    noUncheckedIndexedAccess: true,
    declaration: true,
    noEmit: true,
  });
  const problems = ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));

  expect(program.getSourceFile(pathOf("../dist/index.d.mts"))).toBeDefined();
  expect(problems).toEqual([]);
});
