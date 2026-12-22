import type {
  ArrowFunctionExpression,
  Class,
  FunctionDeclaration,
  FunctionExpression,
  Node,
  Pattern,
} from "estree";
import type { Child } from "../source-index";

export type FunctionNode = FunctionDeclaration | FunctionExpression | ArrowFunctionExpression;

/** Whether a declaration describes something that another file makes. */
export function isAmbient(node: unknown): boolean {
  return !!(node as { declare?: boolean } | undefined)?.declare;
}

export function isNode(value: unknown): value is Node {
  return typeof (value as Node | null)?.type === "string";
}

const functionTypes: ReadonlySet<string> = new Set<FunctionNode["type"]>([
  ...(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"] as const),
]);

export function isFunction(node: Node): node is FunctionNode {
  return functionTypes.has(node.type);
}

/** The parameters that get arguments. TypeScript declares the type of `this` as a first one. */
export function parametersOf({ params }: FunctionNode): Pattern[] {
  const [first] = params;
  return first?.type === "Identifier" && first.name === "this" ? params.slice(1) : params;
}

export function isClass(node: Node): node is Class {
  return node.type === "ClassDeclaration" || node.type === "ClassExpression";
}

export function enclosingFunction(node: Child): (FunctionNode & Child) | undefined {
  for (let { parent } = node; parent; { parent } = parent) if (isFunction(parent)) return parent;
}

/**
 * What decides `this` at a node: the literal or the class that has the method, `ClassBody` for an
 * instance, or the body of a function that a call gives its object.
 */
export function homeOf(node: Child): Child | undefined {
  for (let child = node, { parent } = node; parent; child = parent, { parent } = parent) {
    if (parent.type === "PropertyDefinition" && parent.value === child)
      return parent.static ? parent.parent.parent : parent.parent;
    if (parent.type === "StaticBlock") return parent.parent.parent;
    if (parent.type !== "FunctionDeclaration" && parent.type !== "FunctionExpression") continue;
    const owner = parent.parent;
    if (owner.type === "MethodDefinition") return owner.static ? owner.parent.parent : owner.parent;
    if (owner.type === "Property" && (owner.method || owner.kind !== "init")) return owner.parent;
    return parent.body as Child;
  }
}
