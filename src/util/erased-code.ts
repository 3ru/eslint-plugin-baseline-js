import type { Rule, Scope } from "eslint";
import type {
  ExportAllDeclaration,
  ExportNamedDeclaration,
  ExportSpecifier,
  Identifier,
  ImportDeclaration,
  Node,
} from "estree";
import { isTypeSyntax } from "./ast";

/** What TypeScript parsers add to ESTree. */
interface TypeScriptNode {
  type: string;
  parent?: TypeScriptNode | null;
  body?: TypeScriptNode | TypeScriptNode[];
  const?: boolean;
  declaration?: TypeScriptNode | null;
  declare?: boolean;
  exportKind?: "type" | "value";
  importKind?: "type" | "value";
  moduleReference?: TypeScriptNode;
  value?: unknown;
}

/** Includes `.d.css.ts`, the declarations of a file in another language. */
const DECLARATION_FILE = /\.d(?:\.[cm]?ts|\.[^/\\]+\.ts)$/;
const JAVASCRIPT_FILE = /\.[cm]?jsx?$/;
const TYPESCRIPT_FILE = /\.[cm]?tsx?$/;

const MODULE_STATEMENTS: ReadonlySet<string> = new Set([
  "ExportAllDeclaration",
  "ExportNamedDeclaration",
  "ImportDeclaration",
]);

export function isDeclarationFile(filename: string): boolean {
  return DECLARATION_FILE.test(filename);
}

type ModuleStatement = (ImportDeclaration | ExportNamedDeclaration | ExportAllDeclaration) &
  TypeScriptNode;

function isModuleStatement(node: TypeScriptNode): node is ModuleStatement {
  return MODULE_STATEMENTS.has(node.type);
}

/** Whether a statement at the top of a file makes the file a module. */
function makesModule({ type, moduleReference }: TypeScriptNode): boolean {
  if (type === "TSImportEqualsDeclaration")
    return moduleReference?.type === "TSExternalModuleReference";
  return /^(?:Import|Export|TSExportAssignment)/.test(type);
}

/** TypeScript removes a declared or abstract field and still calls its legacy decorators. */
function erases(node: TypeScriptNode, child: TypeScriptNode | undefined): boolean {
  if (child?.type === "Decorator") return false;
  // TypeScript writes the value of a `const enum` where the code reads it.
  if (node.declare === true || node.const === true || isTypeSyntax(node)) return true;
  // The value of an overload signature.
  const value = node.value as TypeScriptNode | null | undefined;
  return value?.type === "TSEmptyBodyFunctionExpression";
}

function isErasedDeclaration(declaration: TypeScriptNode): boolean {
  switch (declaration.type) {
    case "TSEnumDeclaration":
      return declaration.const === true;
    case "TSModuleDeclaration":
      return isErasedDeclaration(declaration.body as TypeScriptNode);
    case "TSModuleBlock":
      return (declaration.body as TypeScriptNode[]).every((member) =>
        isErasedDeclaration(member.declaration ?? member),
      );
    default:
      return isTypeSyntax(declaration);
  }
}

/**
 * Finds code that TypeScript leaves out of the JavaScript it writes, from syntax and scopes alone.
 *
 * The compiler options `verbatimModuleSyntax`, `preserveConstEnums`, `isolatedModules`,
 * `emitDecoratorMetadata` and `jsx` can keep some of these statements. One file does not show the
 * options, so the statements that depend on them count as erased. An imported name counts as a
 * value, because only the other file shows that it is a type or a `const enum`.
 */
export function createErasedCheck({ filename, sourceCode }: Rule.RuleContext) {
  const usedDeclarations = new Map<Node, boolean>();

  function runs(reference: Scope.Reference & { isValueReference?: boolean }): boolean {
    if (reference.isValueReference === false) return false;
    let child: TypeScriptNode | undefined;
    let node: TypeScriptNode | null | undefined = reference.identifier;
    for (; node; child = node, node = node.parent) {
      if (erases(node, child)) return false;
      // The scope of a file with JSX refers to the factory at its own import.
      if (node.type === "ImportDeclaration") return false;
      if (node.type === "TSImportEqualsDeclaration") return isUsed(node as Node);
    }
    return true;
  }

  function isUsed(declaration: Node): boolean {
    let used = usedDeclarations.get(declaration);
    if (used === undefined) {
      // `import A = B.C` and `import B = A.D` use each other, but no expression uses them.
      usedDeclarations.set(declaration, false);
      const variables = sourceCode.getDeclaredVariables(declaration);
      used = variables.some(({ references }) => references.some(runs));
      usedDeclarations.set(declaration, used);
    }
    return used;
  }

  function isErasedImport(statement: ImportDeclaration & TypeScriptNode): boolean {
    if (statement.importKind === "type") return true;
    if (statement.importKind === undefined || JAVASCRIPT_FILE.test(filename)) return false;
    const importsNames = sourceCode.getTokenBefore(statement.source)?.value === "from";
    if (!importsNames || isUsed(statement)) return false;
    return (
      TYPESCRIPT_FILE.test(filename) ||
      !sourceCode.getDeclaredVariables(statement).some(mayServeTemplate)
    );
  }

  /** A parser of components shows the template's use of a name at the import, or not at all. */
  function mayServeTemplate({ defs, identifiers, references }: Scope.Variable): boolean {
    if (defs.some(({ node }) => (node as TypeScriptNode).importKind === "type")) return false;
    return (
      references.length === 0 ||
      references.some(({ identifier }) => identifiers.some((name) => name === identifier))
    );
  }

  function namesOnlyTypes(name: TypeScriptNode): boolean {
    if (name.type !== "Identifier") return false;
    const { name: text } = name as Identifier;
    const definitions = sourceCode.getScope(name as Identifier).set.get(text)?.defs ?? [];
    return definitions.length > 0 && definitions.every(({ node }) => isErasedDeclaration(node));
  }

  function isErasedStatement(statement: ModuleStatement): boolean {
    if (statement.type === "ImportDeclaration") return isErasedImport(statement);
    if (statement.exportKind === "type") return true;
    if (statement.type === "ExportAllDeclaration") return false;
    const { source, specifiers } = statement;
    if (specifiers.length === 0) return Boolean(source) && !JAVASCRIPT_FILE.test(filename);
    return specifiers.every(
      (specifier: ExportSpecifier & Pick<TypeScriptNode, "exportKind">) =>
        specifier.exportKind === "type" || (!source && namesOnlyTypes(specifier.local)),
    );
  }

  /** Whether other scripts can use the names at the top of the file. */
  const isScript = !/\.[cm]ts$/.test(filename) && !sourceCode.ast.body.some(makesModule);

  /** TypeScript drops `import A = B.C` if no expression uses the name and no other file can. */
  function isUnusedAlias(node: TypeScriptNode): boolean {
    if (node.type !== "TSImportEqualsDeclaration") return false;
    const place = node.parent?.type;
    if (place === "ExportNamedDeclaration" || (place === "Program" && isScript)) return false;
    return !isUsed(node as Node);
  }

  /** Whether the code around a node erases it, so that reports in one place ask once. */
  const surroundings = new Map<TypeScriptNode, boolean>();

  return function isErased(node: Node): boolean {
    const passed: TypeScriptNode[] = [];
    let erased: boolean | undefined;
    let child: TypeScriptNode | undefined;
    let current: TypeScriptNode | null | undefined = node;
    while (current && erased === undefined) {
      if (erases(current, child) || isUnusedAlias(current)) erased = true;
      // A declaration means the same with and without `export`.
      else if (isModuleStatement(current) && !(child && child === current.declaration))
        erased = isErasedStatement(current);
      else {
        erased = surroundings.get(current);
        passed.push(current);
        child = current;
        current = current.parent;
      }
    }
    for (const place of passed) surroundings.set(place, erased ?? false);
    return erased ?? false;
  };
}
