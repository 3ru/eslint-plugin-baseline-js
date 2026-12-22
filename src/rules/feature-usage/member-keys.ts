import type { Rule, Scope, SourceCode } from "eslint";
import type { Expression, Node, Pattern } from "estree";

const OPEN_KEYWORDS: ReadonlySet<string> = new Set([
  "TSBigIntKeyword",
  "TSNumberKeyword",
  "TSStringKeyword",
]);

function hasOpenType(value: Node): boolean {
  switch (value.type) {
    case "BinaryExpression":
    case "UnaryExpression":
    case "UpdateExpression":
      return true;
    case "TemplateLiteral":
      return value.expressions.length > 0;
    case "Literal":
      return typeof value.value === "number";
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

function holdsOpenType({ defs }: Scope.Variable): boolean {
  const [definition] = defs;
  if (defs.length !== 1 || definition.name.type !== "Identifier") return false;
  const declared = annotation(definition.name);
  if (declared) return OPEN_KEYWORDS.has(declared);
  if (definition.type !== "Variable" || definition.node.id !== definition.name) return false;
  const { init } = definition.node;
  if (init) return hasOpenType(init);
  const loop = (definition.parent as Rule.Node).parent as Node | null;
  return loop?.type === "ForInStatement" && loop.left === definition.parent;
}

/**
 * Whether the type of a computed key can name a member: a well-known symbol, or one of a few strings.
 * Syntax shows that most keys, such as `rows[index + 1]`, are any number or any string.
 */
export function canNameMember(key: Expression, sourceCode: SourceCode): boolean {
  if (key.type !== "Identifier") return !hasOpenType(key);
  for (let scope: Scope.Scope | null = sourceCode.getScope(key); scope; scope = scope.upper) {
    const variable = scope.set.get(key.name);
    if (variable) return !holdsOpenType(variable);
  }
  return true;
}
