import type { Scope, SourceCode } from "eslint";
import type { Class, Identifier, Node } from "estree";
import {
  accessOf,
  bindingOf,
  getConstantString,
  getGlobalPath,
  getStaticPropertyName,
  getValueSource,
  isTypeSyntax,
  unwrap,
  usesGlobal,
} from "../../util/ast";
import { maxSources, maxUses } from "./evaluation/limits";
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
  /** Component scripts whose top-level statements can run independently. */
  readonly scripts?: readonly Node[];
  /** The members, properties, class members, global names and strings that spell a name. */
  sitesOf(name: string): readonly Child[];
  /** Those of the sites that are more than a read of a member. */
  changesOf(name: string): readonly Child[];
  hasChange(name: string): boolean;
  /** A type can give a computed key a fixed name without naming it at the write. */
  hasTypeName(name: string): boolean;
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

/** Tokens after a name that show that it is only read, also when the name can be a key. */
const afterName: ReadonlySet<string> = new Set([
  ...[".", "?.", "&&", "||", "??", "==", "!=", "===", "!==", ">", "<=", ">="],
  ...["+", "-", "/", "%", "&", "|", "instanceof"],
]);
/** The same after a member, which is no key. */
const afterMember: ReadonlySet<string> = new Set([
  ...afterName,
  ...["[", "<", "*", "(", ";", "?", ":"],
]);
/** The same after brackets that close behind a name or a member. */
const afterBrackets: ReadonlySet<string> = new Set([...afterMember, "{", "=>"]);
const closing: ReadonlySet<string> = new Set([")", "]"]);
const declaring: ReadonlySet<string> = new Set(["const", "let", "var"]);

export function createSourceIndex(sourceCode: SourceCode): SourceIndex {
  const { ast, visitorKeys } = sourceCode;
  const { tokens } = ast;
  const texts = once(() => createTextIndex(tokens, nodeAt));

  // Tokens

  /** Where a word stands as a token, or alone in a string or in a template. */
  const positionsOf = memoize((text: string): readonly number[] => {
    const { positions } = texts();
    const direct = positions.get(text) ?? [];
    const double = positions.get(`"${text}"`);
    const single = positions.get(`'${text}'`);
    const template = positions.get(`\`${text}\``);
    if (!double && !single && !template) return direct;
    return direct.concat(double ?? [], single ?? [], template ?? []).sort((a, b) => a - b);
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

  function textAt(position: number): string {
    return tokens[position]?.value ?? "";
  }

  function isText(position: number): boolean {
    const type: string = tokens[position].type;
    return type === "String" || type === "Template";
  }

  /** Whether the token can stand where a write, a definition or a string names something. */
  function mayChange(position: number): boolean {
    if (isText(position)) return true;
    let next = position + 1;
    while (closing.has(textAt(next))) next++;
    if (next > position + 1) return !afterBrackets.has(textAt(next));
    return !(isAfterDot(position) ? afterMember : afterName).has(textAt(next));
  }

  function isAfterDot(position: number): boolean {
    const before = textAt(position - 1);
    return before === "." || before === "?.";
  }

  /** Whether the token can only be a variable that the file defines, not a member of its name. */
  function isVariable(position: number, name: string): boolean {
    if (isAfterDot(position) || isText(position)) return false;
    const isKnown =
      declaring.has(textAt(position - 1)) ||
      closing.has(textAt(position + 1)) ||
      !mayChange(position);
    // No declaration in the file names `arguments`, although a scope has it.
    return isKnown && name !== "arguments" && !usesGlobal(sourceCode, name);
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

  function variableOf(node: Identifier): Scope.Variable | undefined {
    const { variable } = bindingOf(node, sourceCode);
    return variable?.defs.length ? variable : undefined;
  }

  // Names

  // The fast token check misses a write such as window["fet" + "ch"] = shim.
  // Only ask the evaluator about the assembled name. It decides whether the
  // expression actually writes the object before this particular read.
  const assembledNames = once(() => {
    const names = new Set<string>();
    for (const node of nodesOf(texts().assembled)) {
      const expression = node.type === "TemplateElement" ? node.parent : node;
      const { parent } = expression;
      if (parent.type === "BinaryExpression" && parent.operator === "+") continue;
      const name = assembledName(expression);
      if (name !== null) names.add(name);
    }
    return names;
  });

  function assembledName(expression: Node): string | null {
    // Count both branches. An initializer can use its predecessor twice or refer to itself.
    let remaining = maxSources;
    function partOf(node: Node): string | null {
      if (remaining-- <= 0) return null;
      const value = getValueSource(node, sourceCode);
      if (value.type === "BinaryExpression" && value.operator === "+") {
        const left = partOf(value.left);
        if (left === null) return null;
        const right = partOf(value.right);
        return right === null ? null : left + right;
      }
      if (value.type === "TemplateLiteral") {
        let text = value.quasis[0].value.cooked;
        for (const [index, part] of value.expressions.entries()) {
          const next = partOf(part);
          const suffix = value.quasis[index + 1].value.cooked;
          if (text == null || next === null || suffix == null) return null;
          text += next + suffix;
        }
        return text ?? null;
      }
      return getConstantString(value, sourceCode);
    }
    return partOf(expression);
  }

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
      if (parent.type !== "Property" || !parent.shorthand) return [parent];
      const { value } = parent;
      const named = (value.type === "AssignmentPattern" ? value.left : value) as Child;
      return isGlobal(named) ? [parent, named] : [parent];
    }
    if (isSymbol(name)) return [];
    if (node.type === "Literal" || node.type === "TemplateElement") return [node];
    return isGlobal(node) && !/^JSX|Specifier$/.test(parent.type) ? [node] : [];
  }

  /** Whether the node names a global. An assignment inside `with` must surely miss the object. */
  function isGlobal(node: Node): boolean {
    if (node.type !== "Identifier") return false;
    const { variable, holder } = bindingOf(node, sourceCode);
    if (variable?.defs.length) return false;
    return holder === "scopes" || (holder === "unknown" && !isTarget(node as Child));
  }

  function* changesAt(name: string): Iterable<Child> {
    for (const position of positionsOf(textOf(name)))
      if (isSymbol(name) || mayChange(position))
        for (const site of sitesAt(position, name))
          if (!/^(?:MemberExpression|Identifier)$/.test(site.type) || isTarget(site)) yield site;
          else if (site.type === "Identifier" && accessOf(site) === "delete") yield site;
    const members = operands().get(name);
    if (members) yield* members;
  }

  /** The members that `delete`, `++` or `--` changes from before. */
  const operands = once(() => {
    const deletes = positionsOf("delete").filter((position) => !isAfterDot(position));
    const updates = ["++", "--"].flatMap(positionsOf).filter(isBeforeMember);
    const byName = new Map<string, Child[]>();
    for (const node of nodesOf([...deletes, ...updates])) {
      if (!("prefix" in node) || !node.prefix) continue;
      const operand = unwrap(node.argument);
      if (operand.type !== "MemberExpression") continue;
      const name = keyOf(operand);
      if (name !== null) entryOf(byName, name, (): Child[] => []).push(operand as Child);
    }
    return byName;
  });

  /** Whether more than one name follows an operator. */
  function isBeforeMember(position: number): boolean {
    const [first, second] = [textAt(position + 1), textAt(position + 2)];
    return /^[(<]$/.test(first) || /^(?:[.[!(]|\?\.)$/.test(second);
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
    scripts: isolatedScripts(sourceCode),
    sitesOf: memoize((name: string) =>
      positionsOf(textOf(name)).flatMap((position) =>
        isVariable(position, name) ? [] : sitesAt(position, name),
      ),
    ),
    isCommon: (name) => positionsOf(textOf(name)).length > maxUses,
    changesOf,
    hasTypeName: memoize((name: string) =>
      positionsOf(name).some((position) => mayChange(position) && !nodeAt(position)),
    ),
    hasChange: memoize((name: string) => {
      for (const _site of changesAt(name)) return true;
      return assembledNames().has(name);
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

/**
 * Svelte runs module and instance scripts in different phases. Props, stores and reactive
 * statements can also change the value an ordinary JavaScript initialization would give.
 */
function isolatedScripts({
  ast,
  visitorKeys,
  scopeManager,
}: SourceCode): readonly Node[] | undefined {
  if (!visitorKeys?.SvelteScriptElement) return;
  const scripts = ast.body.filter(({ type }) => (type as string) === "SvelteScriptElement");
  if (!scripts.length || scripts.length > 2) return;
  // The TypeScript parser can leave an initial dollar sign escaped in the token text.
  const special = ast.tokens.some(
    ({ type, value }) =>
      value === "export" || value === "await" || (type === "Identifier" && /^[\\$]/.test(value)),
  );
  if (special) return;
  if (scripts.length === 1) return scripts;

  // The parser shares a module scope across scripts. Even a constant that the region
  // need not run can shadow a global in the other script.
  const scope = scopeManager.acquire(ast, true);
  if (scope?.type !== "module") return;
  const owner = ({ range }: Pick<Node, "range">) => range && itemAt(scripts, range[0]);
  for (const { defs, references } of scope.variables) {
    if (!defs.length) continue;
    const script = owner(defs[0].name);
    if (!script || defs.some(({ name }) => owner(name) !== script)) return;
    if (references.some(({ identifier }) => owner(identifier) !== script)) return;
  }
  return scripts;
}

/** The text of the token that spells a name. A private name has no token with its `#`. */
function textOf(name: string): string {
  if (isSymbol(name)) return name.slice(2);
  return name[0] === "#" ? name.slice(1) : name;
}

function isSymbol(name: string): boolean {
  return name.startsWith("@@");
}

function createTextIndex(
  tokens: SourceCode["ast"]["tokens"],
  nodeAt: (position: number) => Child | undefined,
) {
  const positions = new Map<string, number[]>();
  const assembled: number[] = [];
  function addText(text: string): number[] {
    const found: number[] = [];
    positions.set(text, found);
    return found;
  }
  tokens.forEach(({ type: tokenType, value }, position) => {
    // Babel can give a tagged template with an invalid escape a null token value.
    if (typeof value !== "string") return;
    // ESLint 9 parsers emit Template tokens even though its TokenType omits them.
    const type: string = tokenType;
    // TypeScript keeps escapes on tokens but decodes them on the identifier.
    const node = type === "Identifier" && value.includes("\\") ? nodeAt(position) : undefined;
    const text = node?.type === "Identifier" ? node.name : value;
    (positions.get(text) ?? addText(text)).push(position);
    // Queue a template only once, even when many of its parts have escapes.
    if (
      value === "+" ||
      (type === "String" && value.includes("\\")) ||
      (type === "Template" &&
        value.startsWith("`") &&
        (value.endsWith("${") || value.includes("\\")))
    )
      assembled.push(position);
  });
  return { positions, assembled };
}

export function contains({ range }: Node, offset: number): boolean {
  return !!range && range[0] <= offset && offset < range[1];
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
