import type {
  ArrowFunctionExpression,
  FunctionDeclaration,
  FunctionExpression,
  Node,
} from "estree";

export type FunctionNode = FunctionDeclaration | FunctionExpression | ArrowFunctionExpression;

/** Whether a declaration describes something that another file makes. */
export function isAmbient(node: unknown): boolean {
  return !!(node as { declare?: boolean } | undefined)?.declare;
}

export function isNode(value: unknown): value is Node {
  return typeof (value as Node | null)?.type === "string";
}
