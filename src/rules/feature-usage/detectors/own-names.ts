import type { CallExpression, Identifier, Node } from "estree";
import { accessOf, getStaticPropertyName, getValueSource, unwrap } from "../../../util/ast";
import { entryOf, once } from "../memoize";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";

/** How a file spells names, and what it does with the values behind them. */
export interface OwnNames {
  /** The string that an expression stands for. Null if the file does not show it. */
  fixedString(node: Node | undefined): string | null;
  /** Whether an expression can stand for a name. The ends of a sum or a template can rule it out. */
  canBe(node: Node, name: string): boolean;
  /** Whether an expression spells a name, or one end of it in a sum or a template. */
  shows(node: Node, name: string): boolean;
  /** The strings that can be a name and have a text as one of their parts. */
  spellingsOf(name: string, part?: string): readonly Child[];
  /** The places that need the value at a node, also through the constants that hold it. */
  usesOf(node: Child): readonly Child[];
}

/** The call of the function that an expression gives. */
export function callAt(callee: Child): CallExpression | undefined {
  const { parent } = callee;
  return parent.type === "CallExpression" && parent.callee === callee ? parent : undefined;
}

/** Whether a place only compares a value, or asks if there is one. */
function isTest(use: Child): boolean {
  const { parent } = use;
  switch (parent.type) {
    case "UnaryExpression":
      return true;
    case "BinaryExpression":
      return parent.operator !== "+";
    case "LogicalExpression":
      return (parent.operator === "&&" && parent.left === use) || isTest(parent);
    default:
      return "test" in parent && parent.test === use;
  }
}

/** Whether a place gives the value of a name to the code around it. */
function isUsed(use: Child): boolean {
  if (use.type === "Property") return use.parent.type === "ObjectPattern";
  if (use.type === "MethodDefinition" || use.type === "PropertyDefinition") return false;
  return accessOf(use) === "read" && !isTest(use) && use.parent.type !== "ExpressionStatement";
}

/** The name of a constant that holds a value for this file only. */
function constantFor(use: Child): Node | undefined {
  const isPattern = use.type === "Property" && use.parent.type === "ObjectPattern";
  const { parent } = isPattern ? use.parent : use;
  if (parent.type !== "VariableDeclarator") return;
  const { parent: declaration } = parent;
  if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const") return;
  if (declaration.parent.type === "ExportNamedDeclaration") return;
  return isPattern ? use.value : parent.id;
}

export function createOwnNames(index: SourceIndex): OwnNames {
  const { sourceCode } = index;
  const sourceOf = (node: Node) => getValueSource(node, sourceCode);

  /** The strings and the parts of templates by their text, with every escape resolved. */
  const strings = once(() => {
    const found = new Map<string, Child[]>();
    for (const token of sourceCode.ast.tokens) {
      if (typeof token.value !== "string" || !/^(?:String|Template|JSXText)$/.test(token.type))
        continue;
      for (const node of index.nodesWithin(token as unknown as Node, token.value)) {
        const part = node.type === "TemplateElement" ? node.value.cooked : null;
        const text = node.type === "Literal" ? String(node.value) : part;
        if (text) entryOf(found, text, (): Child[] => []).push(node);
      }
    }
    return found;
  });

  /** The whole string that a text is a part of. */
  function wholeOf(text: Child): Child {
    let whole = wrapped(text.type === "TemplateElement" ? text.parent : text);
    while (whole.parent.type === "BinaryExpression" && whole.parent.operator === "+")
      whole = wrapped(whole.parent);
    return whole;
  }

  function fixedString(node: Node | undefined): string | null {
    return node ? getStaticPropertyName(sourceOf(node), true, sourceCode) : null;
  }

  /** The text at one end of a string. Empty if the file does not show it. */
  function endOf(string: Node, side: "left" | "right"): string {
    let part = sourceOf(string);
    while (part.type === "BinaryExpression") part = unwrap(part[side] as Node);
    if (part.type !== "TemplateLiteral") return fixedString(part) ?? "";
    return part.quasis[side === "left" ? 0 : part.quasis.length - 1].value.cooked ?? "";
  }

  function isNumber(node: Node): boolean {
    const value = sourceOf(node);
    switch (value.type) {
      case "Literal":
        return typeof value.value === "number";
      case "BinaryExpression":
        return value.operator !== "+";
      case "Identifier":
        return isCounter(value);
      default:
        return value.type === "UnaryExpression" || value.type === "UpdateExpression";
    }
  }

  /** Whether a variable starts as a number and only `++` and `--` change it. */
  function isCounter(name: Identifier): boolean {
    const { defs: [definition] = [], references = [] } = index.variableOf(name) ?? {};
    const start = definition?.type === "Variable" ? definition.node.init : null;
    return (
      start?.type === "Literal" &&
      typeof start.value === "number" &&
      references.every(
        ({ init, identifier }) =>
          init ||
          !isTarget(identifier as Child) ||
          (identifier as Child).parent.type === "UpdateExpression",
      )
    );
  }

  function canBe(node: Node, name: string): boolean {
    if (isNumber(node)) return false;
    return name.startsWith(endOf(node, "left")) && name.endsWith(endOf(node, "right"));
  }

  function shows(node: Node, name: string): boolean {
    if (isNumber(node)) return false;
    const left = endOf(node, "left");
    const right = endOf(node, "right");
    return (left !== "" || right !== "") && name.startsWith(left) && name.endsWith(right);
  }

  function usesOf(node: Child): readonly Child[] {
    const uses = new Set([wrapped(node)]);
    for (const use of uses) {
      const constant = constantFor(use);
      const variable = constant?.type === "Identifier" && index.variableOf(constant);
      if (!variable) continue;
      uses.delete(use);
      for (const { identifier, init } of variable.references)
        if (!init) uses.add(wrapped(identifier as Child));
    }
    return [...uses].filter(isUsed);
  }

  return {
    fixedString,
    canBe,
    shows,
    spellingsOf: (name, part = name) => [
      ...new Set((strings().get(part) ?? []).map(wholeOf).filter((it) => canBe(it, name))),
    ],
    usesOf,
  };
}
