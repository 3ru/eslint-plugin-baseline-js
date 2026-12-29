import type { Rule, SourceCode } from "eslint";
import type { Node, Property } from "estree";
import type { Descriptor } from "../../../baseline/types";
import {
  type GlobalPath,
  getGlobalPath,
  getMemberPropertyNode,
  getPatternPath,
  unwrap,
} from "../../../util/ast";

export interface Match {
  readonly node: Node;
  readonly reference: Node;
  /** The path to the global, if the names in the code make the match. */
  readonly path?: GlobalPath;
}

export interface DescriptorMatch extends Match {
  readonly descriptor: Descriptor;
  readonly isOneOfSeveral?: boolean;
}

const ordinaryErrors: ReadonlySet<string> = new Set([
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);
export const ERROR_CAUSE_CONSTRUCTORS: ReadonlySet<string> = new Set([
  ...ordinaryErrors,
  "AggregateError",
]);

/** A different native error can still read the same options. AggregateError takes them third. */
export function errorsWithSameOptions({ names }: GlobalPath) {
  return names.length === 1 && ordinaryErrors.has(names[0]) ? ordinaryErrors : undefined;
}

/** A nested class's extends clause and computed keys still run in the outer constructor. */
export function superclassOf(sourceCode: SourceCode, reference: Node, delegated = false) {
  let inConstructor = false;
  let nestedBase: Node | undefined;
  for (const node of sourceCode.getAncestors(reference).reverse()) {
    if (node.type === "MethodDefinition" && node.kind === "constructor") inConstructor = true;
    if (node.type !== "ClassDeclaration" && node.type !== "ClassExpression") continue;
    if (!inConstructor) {
      nestedBase ??= node.superClass ?? undefined;
      continue;
    }
    const base = node.superClass;
    if (delegated && nestedBase && base) {
      // es-x checked the nearest class. Its report applies only at the same options position.
      const outer = getGlobalPath(base, sourceCode)?.names.join(".");
      const inner = getGlobalPath(nestedBase, sourceCode)?.names.join(".");
      if (!outer || !ERROR_CAUSE_CONSTRUCTORS.has(outer)) return;
      if ((outer === "AggregateError") !== (inner === "AggregateError")) return;
    }
    return base;
  }
}

/** The dotted name of a member. The base `window` stands for the global object. */
export function nameOf({ base, prop }: { readonly base: string; readonly prop: string }): string {
  return base === "window" ? prop : `${base}.${prop}`;
}

/** Matches an expression that reads a global such as `structuredClone` or `Intl.Segmenter`. */
export function matchGlobalReference(
  sourceCode: SourceCode,
  node: Node,
  name: string,
): Match | undefined {
  const reference = unwrap(node);
  const path = getGlobalPath(reference, sourceCode);
  if (path?.names.join(".") !== name) return;
  return { node: getMemberPropertyNode(reference) ?? reference, reference, path };
}

/** Matches a property of an object pattern that reads such a global. */
export function matchPatternProperty(
  sourceCode: SourceCode,
  node: Property & Rule.NodeParentExtension,
  name: string,
): Match | undefined {
  const source = getPatternSource(node.parent);
  const path = source && getPatternPath(node, source, sourceCode);
  if (path?.names.join(".") === name) return { node: node.key, reference: node, path };
}

/** The expression that a pattern takes apart, if a declaration or an assignment gives it. */
export function getPatternSource(pattern: Rule.Node): Node | undefined {
  const parent: Node | null = pattern.parent;
  if (parent?.type === "VariableDeclarator") return parent.init ?? undefined;
  return parent?.type === "AssignmentExpression" ? parent.right : undefined;
}

/** The expression whose member an expression or a property of a pattern reads. */
export function receiverOf(reference: Node): Node | undefined {
  if (reference.type === "MemberExpression") return reference.object;
  if (reference.type !== "Property") return;
  return getPatternSource((reference as Property & Rule.NodeParentExtension).parent);
}
