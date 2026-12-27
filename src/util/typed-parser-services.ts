import type { Rule } from "eslint";
import type { Node } from "estree";
import type ts from "typescript";

export interface TypedParserServices {
  program: ts.Program;
  esTreeNodeToTSNodeMap: Pick<WeakMap<Node, ts.Node>, "get">;
}

export function getTypedParserServices(context: Rule.RuleContext): TypedParserServices | undefined {
  // SAFETY: ESLint leaves parserServices untyped; TypeScript parsers own this contract.
  const services = context.sourceCode.parserServices as Partial<TypedParserServices> | undefined;
  if (
    typeof services?.esTreeNodeToTSNodeMap?.get !== "function" ||
    typeof services.program?.getTypeChecker !== "function" ||
    !services.program.getTypeChecker()
  )
    return undefined;
  return {
    program: services.program,
    esTreeNodeToTSNodeMap: services.esTreeNodeToTSNodeMap,
  };
}

/** A project can load the DOM from the `@types/web` package instead of a `lib` entry. */
export function isLibraryDeclaration(program: ts.Program, declaration: ts.Declaration): boolean {
  const file = declaration.getSourceFile();
  return (
    program.isSourceFileDefaultLibrary(file) || file.fileName.includes("/node_modules/@types/web/")
  );
}
