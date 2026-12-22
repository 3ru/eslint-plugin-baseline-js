import type { SourceCode } from "eslint";
import type { Node } from "estree";
import { getStaticPropertyName, isTypeSyntax, unwrap } from "../../util/ast";

/** What a file can write, read from its syntax alone, so that most files are never evaluated. */
export interface WriteIndex {
  /** Every property name in the file. */
  readonly names: ReadonlySet<string>;
  /** The names that a class or an object literal gives to a property, and every string. */
  readonly defined: ReadonlySet<string>;
  /** The properties and variables that a statement assigns to. */
  readonly assigned: ReadonlySet<string>;
  /** The expressions and patterns that a spread, a rest pattern or `Object.assign` copies from. */
  readonly copies: readonly Node[];
  /** Whether the file passes `Object.assign` on, so that a copy can happen anywhere. */
  readonly isOpen: boolean;
}

type Child = Node & { readonly parent?: Node };

export function createWriteIndex(sourceCode: SourceCode): WriteIndex {
  const { ast, visitorKeys } = sourceCode;
  const names = new Set<string>();
  const defined = new Set<string>();
  const assigned = new Set<string>();
  const copies: Node[] = [];
  let isOpen = false;

  function add(name: string | null | undefined, kind?: Set<string>): void {
    if (typeof name !== "string") return;
    names.add(name);
    kind?.add(name);
  }

  function visit(node: Child): void {
    const { parent } = node;
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string") add(node.value, defined);
        break;
      case "TemplateElement":
        add(node.value.cooked, defined);
        break;
      case "MemberExpression": {
        const name = getStaticPropertyName(node.property, node.computed, sourceCode);
        add(name, isTarget(node) ? assigned : undefined);
        break;
      }
      case "Identifier":
        if (isTarget(node)) assigned.add(node.name);
        if (node.name === "assign") isOpen ||= !isCalled(node);
        break;
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition": {
        const name = getStaticPropertyName(node.key, node.computed, sourceCode);
        add(name, parent?.type === "ObjectPattern" ? undefined : defined);
        break;
      }
      case "SpreadElement":
        if (parent?.type === "ObjectExpression") copies.push(node.argument);
        break;
      case "RestElement":
        if (parent?.type === "ObjectPattern") copies.push(parent);
        break;
      case "CallExpression": {
        const callee = unwrap(node.callee);
        const name = callee.type === "MemberExpression" ? callee.property : callee;
        if (name.type === "Identifier" && name.name === "assign")
          copies.push(...node.arguments.slice(1));
        break;
      }
    }
  }

  const pending: Node[] = [ast];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (isTypeSyntax(node)) continue;
    visit(node);
    for (const key of visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, Node | (Node | null)[] | null>)[key];
      if (Array.isArray(child)) for (const item of child) item && pending.push(item);
      else if (child) pending.push(child);
    }
  }
  return { names, defined, assigned, copies, isOpen };
}

/** Whether a statement assigns to the expression, alone or as a part of a pattern. */
function isTarget(node: Child): boolean {
  const { parent } = node;
  switch (parent?.type) {
    case "AssignmentExpression":
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return parent.left === node;
    case "UpdateExpression":
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "Property":
      return parent.value === node && (parent as Child).parent?.type === "ObjectPattern";
    default:
      return parent !== undefined && unwrap(parent) !== parent && isTarget(parent);
  }
}

function isCalled(node: Child): boolean {
  const { parent } = node;
  if (parent?.type === "MemberExpression" && parent.property === node) return isCalled(parent);
  return parent?.type === "CallExpression" && parent.callee === node;
}
