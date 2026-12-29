import type { Rule, Scope, SourceCode } from "eslint";
import type { Expression, Node, Pattern } from "estree";
import { bindingOf } from "../../util/ast";

const OPEN_KEYWORDS: ReadonlySet<string> = new Set(["TSBigIntKeyword", "TSNumberKeyword"]);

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

/** A string can narrow to a few names if the program tests it before using it as a key. */
const onlyAsKey = new WeakMap<Scope.Variable, boolean>();

function isOnlyKey(variable: Scope.Variable): boolean {
  let only = onlyAsKey.get(variable);
  if (only === undefined) {
    only = variable.references.every(({ identifier, init }) => {
      const { parent } = identifier as Rule.Node;
      return init || (parent?.type === "MemberExpression" && parent.property === identifier);
    });
    onlyAsKey.set(variable, only);
  }
  return only;
}

function holdsOpenType(variable: Scope.Variable): boolean {
  const { defs } = variable;
  const [definition] = defs;
  if (defs.length !== 1 || definition.name.type !== "Identifier") return false;
  const declared = annotation(definition.name);
  if (declared === "TSStringKeyword") return isOnlyKey(variable);
  if (declared) return OPEN_KEYWORDS.has(declared);
  if (definition.type !== "Variable" || definition.node.id !== definition.name) return false;
  const { init } = definition.node;
  if (
    (init?.type === "TemplateLiteral" && init.expressions.length) ||
    (init?.type === "BinaryExpression" && init.operator === "+")
  )
    return isOnlyKey(variable);
  if (init) return hasOpenType(init);
  const loop = (definition.parent as Rule.Node).parent as Node | null;
  return loop?.type === "ForInStatement" && loop.left === definition.parent && isOnlyKey(variable);
}

/**
 * Whether the type of a computed key can name a member: a well-known symbol, or one of a few strings.
 * Syntax shows that most keys, such as `rows[index + 1]`, are any number or any string.
 */
export function canNameMember(key: Expression, sourceCode: SourceCode): boolean {
  if (key.type !== "Identifier") return !hasOpenType(key);
  const { variable } = bindingOf(key, sourceCode);
  return !variable || !holdsOpenType(variable);
}
