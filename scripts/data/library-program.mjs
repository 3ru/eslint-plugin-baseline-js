import ts from "typescript";

/**
 * A program that contains only TypeScript's own library, with an empty file to ask from.
 *
 * @returns {{ checker: ts.TypeChecker, location: ts.SourceFile }}
 */
export function createLibraryProgram() {
  const fileName = "__baseline_js_library__.ts";
  const location = ts.createSourceFile(fileName, "export {};", ts.ScriptTarget.ESNext, true);
  const options = { target: ts.ScriptTarget.ESNext, lib: ["lib.esnext.full.d.ts"], noEmit: true };
  const host = ts.createCompilerHost(options, true);
  const program = ts.createProgram([fileName], options, {
    ...host,
    getSourceFile: (name, ...rest) =>
      name === fileName ? location : host.getSourceFile(name, ...rest),
  });
  return { checker: program.getTypeChecker(), location };
}
