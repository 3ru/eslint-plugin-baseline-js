import type { Scope, SourceCode } from "eslint";
import type { Class, Identifier, Node } from "estree";
import {
  accessOf,
  getGlobalPath,
  getStaticPropertyName,
  isTypeSyntax,
  unwrap,
} from "../../util/ast";
import { maxUses } from "./evaluation/limits";
import { enclosingFunction, type FunctionNode, isClass, isFunction } from "./evaluation/syntax";
import { entryOf, memoize, once } from "./memoize";

export type Child = Node & { readonly parent: Child };
type Range = readonly [number, number];

export interface ThrowingCall {
  readonly call: Child;
  readonly statement: Child;
  /** Whether every call throws, because the `throw` stands in no other statement. */
  readonly isCertain: boolean;
}

/**
 * Finds the places in a file that name something. It looks names up in the tokens and visits only
 * the nodes around them, so a question about one name does not walk the file.
 */
export interface SourceIndex {
  readonly sourceCode: SourceCode;
  /** The members, properties, class members, global names and strings that spell a name. */
  sitesOf(name: string): readonly Child[];
  /** Those of the sites that are more than a read of a member. */
  changesOf(name: string): readonly Child[];
  hasChange(name: string): boolean;
  /** Whether more places spell the name than an evaluation can follow. */
  isCommon(name: string): boolean;
  /** The nodes at the tokens with a text inside a node or another stretch of the file. */
  nodesWithin(code: Pick<Node, "range">, text: string): readonly Child[];
  /** Those that belong to a function, or to the file, and not to a function inside it. */
  nodesOwnedBy(owner: Node, text: string): readonly Child[];
  /** The calls in a function, or in the file, of functions that have a `throw`. */
  throwsIn(owner: Node): readonly ThrowingCall[];
  countTokens(range: Range | undefined, text: string): number;
  classes(): readonly Class[];
  /** What spreads, rest patterns and `Object.assign` copy from. Null if the file passes it on. */
  copies(): readonly (Node | null)[];
  /** The variable that the file defines under a name. */
  variableOf(node: Identifier): Scope.Variable | undefined;
  /** The places that give a variable another value than its declaration. */
  changesTo(variable: Scope.Variable): readonly Child[];
  /** The variables that name a function or a class. A class has one inside and one outside. */
  namesOf(node: FunctionNode | Class): readonly Scope.Variable[];
  /** The function or the class that an expression certainly names. */
  definitionOf(expression: Node): FunctionNode | Class | undefined;
  /** The name that a member, a property or a class member gives. Null if only a run can tell. */
  keyOf(node: Node): string | null;
}

/** Tokens after a name that show that it is only read. */
const afterRead = [
  ...[".", "?.", "[", "&&", "||", "??", "==", "!=", "===", "!==", "<", ">", "<=", ">="],
  ...["+", "-", "*", "/", "%", "&", "|", "in", "instanceof", "as"],
];
const afterVariable: ReadonlySet<string> = new Set([...afterRead, ")", "]"]);
const afterMember: ReadonlySet<string> = new Set([...afterRead, "(", ";", "?", ":"]);
const declaring: ReadonlySet<string> = new Set(["const", "let", "var"]);

export function createSourceIndex(sourceCode: SourceCode): SourceIndex {
  const { ast, visitorKeys } = sourceCode;
  const { tokens } = ast;
  let texts: TextIndex | undefined;
  let globals: ReadonlySet<string> | undefined;

  // Tokens

  /** Where a word stands as a token, or alone in a string or in a template. */
  const positionsOf = memoize((text: string): readonly number[] => {
    texts ??= createTextIndex(tokens);
    const found: number[] = [];
    for (const token of [text, `"${text}"`, `'${text}'`, `\`${text}\``])
      for (let at = texts.last.get(token); at !== undefined; at = texts.previous[at])
        found.push(at);
    return found.sort((a, b) => a - b);
  });

  function positionsIn([start, end]: Range, text: string): readonly number[] {
    const found = positionsOf(text);
    return found.length ? found.slice(countBefore(found, start), countBefore(found, end)) : found;
  }

  /** How many of some positions are before an offset. */
  function countBefore(found: readonly number[], offset: number): number {
    let [low, high] = [0, found.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tokens[found[middle]].range[0] < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** Whether the token can stand where a write, a definition or a string names something. */
  function mayChange(position: number): boolean {
    const type: string = tokens[position].type;
    if (type === "String" || type === "Template") return true;
    const after = tokens[position + 1]?.value;
    return !(isAfterDot(position) ? afterMember : afterVariable).has(after);
  }

  function isAfterDot(position: number): boolean {
    const before = tokens[position - 1]?.value;
    return before === "." || before === "?.";
  }

  /** Whether the token can only be a variable that the file defines, not a member of its name. */
  function isVariable(position: number, name: string): boolean {
    if (isAfterDot(position)) return false;
    const isKnown = declaring.has(tokens[position - 1]?.value) || !mayChange(position);
    return isKnown && !isGlobal(name);
  }

  function isGlobal(name: string): boolean {
    // The file does not declare this name, although a scope has it.
    if (name === "arguments") return true;
    const { through = [], set } = sourceCode.scopeManager.globalScope ?? {};
    globals ??= new Set(through.map(({ identifier }) => (identifier as Identifier).name));
    return globals.has(name) || set?.get(name)?.defs.length === 0;
  }

  // Nodes

  function childAt(node: Node, offset: number): Node | undefined {
    for (const key of visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, Node | (Node | null)[] | null>)[key];
      if (Array.isArray(child)) {
        const item = itemAt(child, offset);
        if (item) return item;
      } else if (child && contains(child, offset)) return child;
    }
  }

  /** The node that the last search ended at. The next one is often near it. */
  let last: Node = ast;

  const nodeAt = memoize((position: number): Child | undefined => {
    const [offset] = tokens[position].range;
    while (last !== ast && !contains(last, offset)) last = (last as Child).parent;
    for (let child = childAt(last, offset); child; child = childAt(last, offset)) {
      if (isTypeSyntax(child)) return;
      last = child;
    }
    return last === ast ? undefined : (last as Child);
  });

  function nodesOf(found: readonly number[]): Child[] {
    return found.flatMap((position) => nodeAt(position) ?? []);
  }

  const ownedNodes = memoize((text: string): ReadonlyMap<Node, readonly Child[]> => {
    const owned = new Map<Node, Child[]>();
    for (const node of nodesOf(positionsOf(text)))
      entryOf(owned, enclosingFunction(node) ?? ast, (): Child[] => []).push(node);
    return owned;
  });

  const throwingCalls = once((): ReadonlyMap<Node, readonly ThrowingCall[]> => {
    const owned = new Map<Node, ThrowingCall[]>();
    for (const [thrower, statements] of ownedNodes("throw"))
      for (const { references } of isFunction(thrower) ? namesOf(thrower) : [])
        for (const { identifier } of references) {
          const callee = wrapped(identifier as Child);
          const call = callee.parent;
          if (call.type !== "CallExpression" || call.callee !== callee) continue;
          const owner = enclosingFunction(call) ?? ast;
          for (const statement of statements)
            entryOf(owned, owner, (): ThrowingCall[] => []).push({
              ...{ call, statement },
              isCertain: statement.parent.parent === thrower,
            });
        }
    return owned;
  });

  const namesOf = (node: FunctionNode | Class): readonly Scope.Variable[] =>
    sourceCode.scopeManager
      .getDeclaredVariables(node)
      .filter(({ defs }) => defs.some((definition) => definition.type !== "Parameter"));

  function keyOf(node: Node): string | null {
    const key = "key" in node ? node.key : "property" in node ? node.property : null;
    if (!key) return null;
    if (key.type === "PrivateIdentifier") return `#${key.name}`;
    const isComputed = "computed" in node && node.computed;
    return (
      getStaticPropertyName(key, isComputed, sourceCode) ?? (isComputed ? symbolOf(key) : null)
    );
  }

  /** The name that the data gives to a well-known symbol. */
  const symbolOf = memoize((key: Node): string | null => {
    const [owner, name, ...others] = getGlobalPath(key, sourceCode)?.names ?? [];
    return owner === "Symbol" && name && !others.length ? `@@${name}` : null;
  });

  const variableOf = memoize((node: Identifier): Scope.Variable | undefined => {
    for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
      const variable = scope.set.get(node.name);
      if (variable) return variable.defs.length ? variable : undefined;
    }
  });

  // Names

  /** The nodes that spell a name at a position: a member or a property instead of its key. */
  function sitesAt(position: number, name: string): readonly Child[] {
    const node = isSymbol(name) ? nodeAt(position)?.parent : nodeAt(position);
    if (!node) return [];
    const { parent } = node;
    const isKey =
      (parent.type === "MemberExpression" && parent.property === node) ||
      ("key" in parent && parent.key === node);
    if (isKey) {
      if (keyOf(parent) !== name) return [];
      const value = parent.type === "Property" && parent.shorthand && (parent.value as Child);
      const isGlobal = value && value.type === "Identifier" && !variableOf(value);
      return isGlobal ? [parent, value] : [parent];
    }
    if (isSymbol(name)) return [];
    if (node.type === "Literal" || node.type === "TemplateElement") return [node];
    const isGlobal = node.type === "Identifier" && !/^JSX|Specifier$/.test(parent.type);
    return isGlobal && !variableOf(node) ? [node] : [];
  }

  function* changesAt(name: string): Iterable<Child> {
    for (const position of positionsOf(textOf(name)))
      if (mayChange(position))
        for (const site of sitesAt(position, name))
          if (!/^(?:MemberExpression|Identifier)$/.test(site.type) || isTarget(site)) yield site;
          else if (site.type === "Identifier" && accessOf(site) === "delete") yield site;
    for (const member of operands()) if (keyOf(member) === name) yield member;
  }

  /** The members that `delete`, `++` or `--` changes from before. */
  let operandList: readonly Child[] | undefined;
  function operands(): readonly Child[] {
    operandList ??= ["delete", "++", "--"].flatMap((operator) =>
      nodesOf(positionsOf(operator).filter(isBeforeMember)).flatMap((node) => {
        const operand = "argument" in node && unwrap(node.argument as Node);
        return operand && operand.type === "MemberExpression" ? [operand as Child] : [];
      }),
    );
    return operandList;
  }

  function isBeforeMember(position: number): boolean {
    return tokens[position + 1]?.value === "(" || afterVariable.has(tokens[position + 2]?.value);
  }

  function findCopies(): (Node | null)[] {
    const patterns = nodesOf(positionsOf("...")).flatMap((node): readonly Node[] => {
      if (node.type === "SpreadElement" && node.parent.type === "ObjectExpression")
        return [node.argument];
      const isRest = node.type === "RestElement" && node.parent.type === "ObjectPattern";
      return isRest ? [node.parent] : [];
    });
    const calls = nodesOf(positionsOf("assign")).flatMap((node): readonly (Node | null)[] => {
      const isMember = node.parent.type === "MemberExpression" && node.parent.property === node;
      const callee = wrapped(isMember ? node.parent : node);
      const { parent } = callee;
      if (parent.type !== "CallExpression" || parent.callee !== callee) return [null];
      return parent.arguments.slice(1);
    });
    return [...patterns, ...calls];
  }

  const changesOf = memoize((name: string): readonly Child[] => [...changesAt(name)]);

  let classList: readonly Class[] | undefined;
  return {
    sourceCode,
    sitesOf: memoize((name: string) =>
      positionsOf(textOf(name)).flatMap((position) =>
        isVariable(position, name) ? [] : sitesAt(position, name),
      ),
    ),
    isCommon: (name) => positionsOf(textOf(name)).length > maxUses,
    changesOf,
    hasChange: memoize((name: string) => {
      for (const _site of changesAt(name)) return true;
      return false;
    }),
    countTokens: (range, text) => (range ? positionsIn(range, text).length : 0),
    nodesWithin: (owner, text) => nodesOf(positionsIn(owner.range ?? [0, 0], text)),
    nodesOwnedBy: (owner, text) => ownedNodes(text).get(owner) ?? [],
    throwsIn: (owner) => throwingCalls().get(owner) ?? [],
    classes() {
      classList ??= nodesOf(positionsOf("class")).flatMap((node) => (isClass(node) ? [node] : []));
      return classList;
    },
    variableOf,
    changesTo: memoize(({ references }: Scope.Variable) =>
      references.flatMap(({ identifier, init }) =>
        !init && isTarget(identifier as Child) ? [identifier as Child] : [],
      ),
    ),
    namesOf,
    definitionOf(expression) {
      const node = unwrap(expression);
      if (isFunction(node) || isClass(node)) return node;
      const variable = node.type === "Identifier" ? variableOf(node) : undefined;
      if (variable?.defs.length !== 1 || variable.references.some((it) => it.isWrite() && !it.init))
        return;
      const [definition] = variable.defs;
      if (definition.type === "Parameter") return;
      const value = definition.type === "Variable" ? definition.node.init : definition.node;
      const made = value && unwrap(value);
      return made && (isFunction(made) || isClass(made)) ? made : undefined;
    },
    keyOf,
    copies: findCopies,
  };
}

/** The text of the token that spells a name. A private name has no token with its `#`. */
function textOf(name: string): string {
  if (isSymbol(name)) return name.slice(2);
  return name[0] === "#" ? name.slice(1) : name;
}

function isSymbol(name: string): boolean {
  return name.startsWith("@@");
}

/** The tokens of each text as a chain, which costs no list for a text that nothing asks for. */
interface TextIndex {
  readonly last: ReadonlyMap<string, number>;
  /** The position of the nearest earlier token with the text that the token at a position has. */
  readonly previous: readonly (number | undefined)[];
}

function createTextIndex(tokens: SourceCode["ast"]["tokens"]): TextIndex {
  const last = new Map<string, number>();
  const previous = tokens.map(({ value }, position) => {
    const before = last.get(value);
    last.set(value, position);
    return before;
  });
  return { last, previous };
}

export function contains({ range = [0, 0] }: Node, offset: number): boolean {
  return range[0] <= offset && offset < range[1];
}

/** The item of a list in source order that has an offset. */
function itemAt(items: readonly (Node | null)[], offset: number): Node | undefined {
  let [low, high] = [0, items.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    // A hole in an array literal is null.
    const range = items[middle]?.range;
    if (!range) return items.find((item) => item && contains(item, offset)) ?? undefined;
    if (offset < range[0]) high = middle;
    else if (offset < range[1]) return items[middle] ?? undefined;
    else low = middle + 1;
  }
}

/** The outermost expression that has the same value because only type syntax wraps the node. */
export function wrapped(node: Child): Child {
  let outer = node;
  while (outer.parent && unwrap(outer.parent) !== outer.parent) outer = outer.parent;
  return outer;
}

/** Whether a statement assigns to the expression, alone or as a part of a pattern. */
export function isTarget(node: Child): boolean {
  const access = accessOf(node);
  return access === "write" || access === "update";
}
