import type { Rule, Scope, SourceCode } from "eslint";
import type { Expression, Node, Pattern } from "estree";

const nonSymbolAnnotations: ReadonlySet<string> = new Set([
  "TSBigIntKeyword",
  "TSNumberKeyword",
  "TSStringKeyword",
]);

function isNeverSymbol(value: Node): boolean {
  switch (value.type) {
    case "BinaryExpression":
    case "TemplateLiteral":
    case "UnaryExpression":
    case "UpdateExpression":
      return true;
    case "Literal":
      return typeof value.value === "number" || typeof value.value === "string";
    default:
      return false;
  }
}

function annotation(pattern: Pattern): string | undefined {
  // SAFETY: TypeScript parsers add annotations that ESTree does not describe.
  const { typeAnnotation } = pattern as {
    typeAnnotation?: { typeAnnotation: { type: string } };
  };
  return typeAnnotation?.typeAnnotation.type;
}

function neverHoldsSymbol({ defs }: Scope.Variable): boolean {
  const [definition] = defs;
  if (defs.length !== 1 || definition.name.type !== "Identifier") return false;
  const declared = annotation(definition.name);
  if (declared) return nonSymbolAnnotations.has(declared);
  if (definition.type !== "Variable" || definition.node.id !== definition.name) return false;
  const { init } = definition.node;
  if (init) return isNeverSymbol(init);
  const loop = (definition.parent as Rule.Node).parent as Node | null;
  return loop?.type === "ForInStatement" && loop.left === definition.parent;
}

export function canBeSymbol(key: Expression, sourceCode: SourceCode): boolean {
  if (key.type !== "Identifier") return !isNeverSymbol(key);
  for (let scope: Scope.Scope | null = sourceCode.getScope(key); scope; scope = scope.upper) {
    const variable = scope.set.get(key.name);
    if (variable) return !neverHoldsSymbol(variable);
  }
  return true;
}
