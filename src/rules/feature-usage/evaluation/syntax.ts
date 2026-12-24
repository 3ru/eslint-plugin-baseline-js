import type { Scope } from "eslint";
import type {
  ArrowFunctionExpression,
  BreakStatement,
  Class,
  ContinueStatement,
  FunctionDeclaration,
  FunctionExpression,
  ModuleDeclaration,
  Node,
  Pattern,
  Statement,
} from "estree";
import { isTypeSyntax, unwrap } from "../../../util/ast";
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

/** Whether an optional chain gives the value of an expression. */
export function isChain(node: Node): boolean {
  return (
    node.type === "ChainExpression" ||
    ("expression" in node && unwrap(node) !== node && isChain(node.expression as Node))
  );
}

/** Whether running some code can throw. Only a few kinds of syntax never do. */
export function mayThrow(node: Node | null | undefined): boolean {
  if (!node || isTypeSyntax(node)) return false;
  switch (node.type) {
    case "ArrowFunctionExpression":
    case "BreakStatement":
    case "ContinueStatement":
    case "EmptyStatement":
    case "ExportAllDeclaration":
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "Identifier":
    case "ImportDeclaration":
    case "Literal":
    case "ThisExpression":
      return false;
    case "ArrayExpression":
      return node.elements.some(
        (element) => element?.type === "SpreadElement" || mayThrow(element),
      );
    case "ObjectExpression":
      return node.properties.some(
        (property) =>
          property.type === "SpreadElement" || property.computed || mayThrow(property.value),
      );
    case "AssignmentExpression":
      return node.operator !== "=" || node.left.type !== "Identifier" || mayThrow(node.right);
    case "UnaryExpression":
      return !["!", "typeof", "void"].includes(node.operator) || mayThrow(node.argument);
    case "BinaryExpression":
      return !["===", "!=="].includes(node.operator) || mayThrow(node.left) || mayThrow(node.right);
    case "LogicalExpression":
      return mayThrow(node.left) || mayThrow(node.right);
    case "ConditionalExpression":
    case "IfStatement":
      return [node.test, node.consequent, node.alternate].some(mayThrow);
    case "ExportNamedDeclaration":
      return mayThrow(node.declaration);
    case "VariableDeclaration":
      return node.declarations.some(({ id, init }) => id.type !== "Identifier" || mayThrow(init));
    case "BlockStatement":
      return node.body.some(mayThrow);
    case "ExpressionStatement":
      return mayThrow(node.expression);
    case "LabeledStatement":
      return mayThrow(node.body);
    case "ReturnStatement":
      return mayThrow(node.argument);
    default:
      return unwrap(node) === node || mayThrow(unwrap(node));
  }
}

/** The syntax that a parser for TypeScript adds to the statements and class members of ESTree. */
type AddedStep =
  | "AccessorProperty"
  | "TSEnumDeclaration"
  | "TSExportAssignment"
  | "TSImportEqualsDeclaration"
  | "TSModuleBlock"
  | "TSModuleDeclaration";

type Step =
  | (Statement | ModuleDeclaration)["type"]
  | ("VariableDeclarator" | "SwitchCase" | "CatchClause")
  | ("MethodDefinition" | "PropertyDefinition" | "StaticBlock")
  | AddedStep;

const stepNames: Readonly<Record<Step, true>> = {
  ...{ BlockStatement: true, StaticBlock: true, TSModuleBlock: true },
  ...{ EmptyStatement: true, ExpressionStatement: true, DebuggerStatement: true },
  ...{ IfStatement: true, SwitchStatement: true, SwitchCase: true, WithStatement: true },
  ...{ WhileStatement: true, DoWhileStatement: true, ForStatement: true },
  ...{ ForInStatement: true, ForOfStatement: true, LabeledStatement: true },
  ...{ BreakStatement: true, ContinueStatement: true, ReturnStatement: true },
  ...{ ThrowStatement: true, TryStatement: true, CatchClause: true },
  ...{ VariableDeclaration: true, VariableDeclarator: true, TSEnumDeclaration: true },
  ...{ FunctionDeclaration: true, ClassDeclaration: true, TSModuleDeclaration: true },
  ...{ MethodDefinition: true, PropertyDefinition: true, AccessorProperty: true },
  ...{ ImportDeclaration: true, ExportNamedDeclaration: true, ExportDefaultDeclaration: true },
  ...{ ExportAllDeclaration: true, TSExportAssignment: true, TSImportEqualsDeclaration: true },
};
const steps: ReadonlySet<string> = new Set(Object.keys(stepNames));

/** Whether a node runs on its own: a statement, a declaration or a member of a class. */
export function isStep({ type }: Node): boolean {
  return steps.has(type);
}

export function isFunction(node: Node): node is FunctionNode {
  return functionTypes.has(node.type);
}

/**
 * What gives a variable its value before a statement writes it. The last function of a name wins.
 * https://tc39.es/ecma262/#sec-functiondeclarationinstantiation
 */
export function definitionOf({ defs }: Scope.Variable): Scope.Definition {
  const definitions = defs.filter(({ node }) => !isTypeSyntax(node));
  const functions = definitions.filter(({ node }) => node.type === "FunctionDeclaration");
  return functions[functions.length - 1] ?? definitions[0] ?? defs[0];
}

/** The statements that a `break` without a label leaves. */
const breakable: ReadonlySet<string> = new Set<Statement["type"]>([
  ...(["ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement"] as const),
  ...(["DoWhileStatement", "SwitchStatement"] as const),
]);

export function isJumpTarget({ type }: Node): boolean {
  return type === "LabeledStatement" || breakable.has(type);
}

/** The statement that a `break` or `continue` leaves, or starts again. */
export function targetOf(jump: (BreakStatement | ContinueStatement) & Child): Child {
  const { label, type } = jump;
  const isTarget = (node: Child) =>
    label
      ? node.type === "LabeledStatement" && node.label.name === label.name
      : breakable.has(node.type) && (type === "BreakStatement" || node.type !== "SwitchStatement");
  let target = jump.parent;
  while (target.parent && !isTarget(target)) target = target.parent;
  return target;
}

/** The parameters that get arguments. TypeScript declares the type of `this` as a first one. */
export function parametersOf({ params }: FunctionNode): Pattern[] {
  const [first] = params;
  return first?.type === "Identifier" && first.name === "this" ? params.slice(1) : params;
}

/** The function that `new` runs, if the class itself has one. */
export function constructorOf({ body }: Class): FunctionExpression | undefined {
  for (const member of body.body)
    if (member.type === "MethodDefinition" && member.kind === "constructor") return member.value;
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
