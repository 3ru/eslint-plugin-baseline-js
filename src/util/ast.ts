import type { Rule, Scope, SourceCode } from "eslint";
import type {
  CallExpression,
  Identifier,
  NewExpression,
  Node,
  ObjectExpression,
  Property,
  SpreadElement,
  VariableDeclaration,
} from "estree";

/**
 * What gives a name its meaning: the scopes, or the object of a `with` statement. It is unknown if
 * nothing in the file shows whether that object has the name.
 */
type Holder = "scopes" | "object" | "unknown";

export interface Binding {
  /** What the scopes say. A global has none, or one without definitions if a configuration lists it. */
  readonly variable: Scope.Variable | undefined;
  readonly holder: Holder;
}

const bindings = new WeakMap<Scope.Scope, Map<string, Binding>>();

function bindingIn(scope: Scope.Scope, name: string, sourceCode: SourceCode): Binding {
  let known = bindings.get(scope);
  if (!known) {
    known = new Map();
    bindings.set(scope, known);
  }
  let binding = known.get(name);
  if (!binding) {
    const { block, set, upper } = scope;
    const variable = set.get(name);
    binding =
      variable || !upper ? { variable, holder: "scopes" } : bindingIn(upper, name, sourceCode);
    if (block.type === "WithStatement")
      binding = bindingInWith(block.object, name, binding, sourceCode);
    known.set(name, binding);
  }
  return binding;
}

function bindingInWith(
  object: Node,
  name: string,
  outside: Binding,
  sourceCode: SourceCode,
): Binding {
  const origin = originOfWith(object, sourceCode);
  if (typeof origin === "string" && GLOBAL_OBJECT_NAMES.has(origin))
    return outside.variable?.defs.length ? outside : { ...outside, holder: "scopes" };
  const isMember = hasMember(object, origin, name, sourceCode);
  if (isMember) return { ...outside, holder: "object" };
  if (isMember === false || outside.holder === "object") return outside;
  return { ...outside, holder: "unknown" };
}

export function bindingOf(node: Identifier, sourceCode: SourceCode): Binding {
  const scope = sourceCode.getScope(node);
  const outer = isWithObject(node, scope, sourceCode) ? scope.upper : null;
  return bindingIn(outer ?? scope, node.name, sourceCode);
}

/** Whether the node is in the object of the statement that owns the scope, and not in its body. */
function isWithObject(node: Node, { type, block }: Scope.Scope, sourceCode: SourceCode): boolean {
  if (type !== "with" || block.type !== "WithStatement") return false;
  return block.object === node || sourceCode.getAncestors(node).includes(block.object);
}

/** Built-in globals have no definitions. Explicit declarations shadow them. */
function isShadowed({ variable, holder }: Binding): boolean {
  return (
    holder === "object" ||
    (!!variable && (variable.scope.type !== "global" || variable.defs.length > 0))
  );
}

/** Where an object comes from: the literal that makes it, or a path to it. Null if unknown. */
type Origin = Node | string | null;

const withOrigins = new WeakMap<Node, Origin>();

/** The origin of the object of a `with` statement. The statements around it can hide its name. */
function originOfWith(object: Node, sourceCode: SourceCode): Origin {
  let origin = withOrigins.get(object);
  if (origin === undefined) {
    let root = unwrap(object);
    while (root.type === "MemberExpression") root = unwrap(root.object);
    const isHidden = root.type === "Identifier" && bindingOf(root, sourceCode).holder === "object";
    origin = isHidden ? null : originOf(object, sourceCode);
    withOrigins.set(object, origin);
  }
  return origin;
}

/** Reads names as the scopes do, because the members of an object depend on origins. */
function originOf(object: Node, sourceCode: SourceCode): Origin {
  const names: string[] = [];
  const passed = new Set<Scope.Variable>();
  let next: Node | null = object;
  while (next) {
    const node = unwrap(next);
    if (/^(?:Array|ArrowFunction|Function|Object)Expression$/.test(node.type))
      return names.length ? null : node;
    if (node.type === "MemberExpression") {
      const name = spelledKey(node.property, node.computed);
      if (name === null) return null;
      names.push(name);
      next = node.object;
    } else if (node.type === "CallExpression" || node.type === "NewExpression") {
      // A function of the platform that gets no object cannot return one of the file.
      if (node.arguments.some(({ type }) => type !== "Literal")) return null;
      names.push("()");
      next = node.callee;
    } else if (node.type === "Identifier") {
      const variable = findVariable(node, sourceCode);
      if (!variable?.defs.length) return pathFrom([node.name, ...names.reverse()]);
      if (passed.has(variable)) return null;
      passed.add(variable);
      next = readOnlyValue(variable);
    } else return null;
  }
  return null;
}

function findVariable(node: Identifier, sourceCode: SourceCode): Scope.Variable | undefined {
  let scope: Scope.Scope | null = sourceCode.getScope(node);
  while (scope && !scope.set.has(node.name)) scope = scope.upper;
  return scope?.set.get(node.name);
}

/** `window.document` and `document` are one path. */
function pathFrom(names: readonly string[]): string {
  const start = names.findIndex((name) => !GLOBAL_OBJECT_NAMES.has(name));
  return names.slice(start).join(".");
}

/** Two globals are two objects, but two longer paths can lead to one. */
function mayBeSame(left: Origin, right: Origin): boolean {
  if (!left || !right || left === right) return true;
  return typeof left === "string" && typeof right === "string" && `${left}${right}`.includes(".");
}

/** Whether the file gives an object a member of its own. Undefined if only a run can tell. */
function hasMember(
  object: Node,
  origin: Origin,
  name: string,
  sourceCode: SourceCode,
): boolean | undefined {
  const isPath = typeof origin === "string";
  const value = origin && !isPath ? memberOf(origin, name) : undefined;
  const { assigned, keys, isOpen } = givenMembers(sourceCode);
  const targets = assigned.get(name) ?? [];
  // Every object inherits from it.
  if (targets.includes("Object.prototype")) return true;
  if (value === null && origin === unwrap(object)) return false;
  if (targets.some((target) => mayBeSame(target, origin))) return true;
  // `{ structuredClone }` has the member of the platform.
  if (value) return originOf(value, sourceCode) === name ? undefined : true;
  if (keys.has(name) && (isOpen || (value === undefined && !isPath))) return true;
  // A proxy can have every name.
  if (!origin && usesGlobal(sourceCode, "Proxy")) return true;
  return value === null && !isOpen ? false : undefined;
}

/** The value that a literal gives a member. Null if it gives none, undefined if only a run can tell. */
function memberOf(literal: Node, name: string): Node | null | undefined {
  let value: Node | null | undefined = null;
  if (literal.type !== "ObjectExpression") return value;
  for (const property of literal.properties) {
    const key = property.type === "Property" ? spelledKey(property.key, property.computed) : null;
    if (key === name && property.type === "Property") value = property.value;
    else if (!value && (key === null || key === "__proto__")) value = undefined;
  }
  return value;
}

/** How the file gives members to objects. */
interface GivenMembers {
  /** The keys of its literals and classes. */
  readonly keys: ReadonlySet<string>;
  /** The origins of the objects that it assigns a member to, by the name of the member. */
  readonly assigned: ReadonlyMap<string, readonly Origin[]>;
  /** Whether a statement gives a member without showing both the object and the name. */
  readonly isOpen: boolean;
}

const givenByFile = new WeakMap<Node, GivenMembers>();

/** The built-in functions that give members to an object. */
const DEFINERS: ReadonlySet<string> = new Set([
  ...["assign", "defineProperties", "defineProperty", "set", "setPrototypeOf"],
  ...["__defineGetter__", "__defineSetter__"],
]);

function givenMembers(sourceCode: SourceCode): GivenMembers {
  const { ast, visitorKeys } = sourceCode;
  const known = givenByFile.get(ast);
  if (known) return known;

  const [keys, strings] = [new Set<string>(), new Set<string>()];
  const assigned = new Map<string, Origin[]>();
  let isOpen = false;

  function addKey(name: string | null, isShared: boolean): void {
    if (name === null) isOpen = true;
    else if (isShared) keys.add(name);
  }

  function addAssigned(object: Node, name: string | null): void {
    if (name === null || name === "__proto__") isOpen = true;
    else {
      const targets = assigned.get(name) ?? [];
      assigned.set(name, targets);
      targets.push(originOf(object, sourceCode));
    }
  }

  const nodes: Node[] = [ast];
  for (const node of nodes) {
    switch (node.type) {
      case "Property": {
        const { parent } = node as Rule.Node & Property;
        // Nothing else has the object that a `with` statement makes for itself.
        const isShared = parent.parent?.type !== "WithStatement";
        if (parent.type === "ObjectExpression")
          addKey(spelledKey(node.key, node.computed), isShared);
        break;
      }
      case "PropertyDefinition":
      case "MethodDefinition":
        addKey(spelledKey(node.key, node.computed), true);
        break;
      case "MemberExpression": {
        const name = spelledKey(node.property, node.computed);
        const access = accessOf(node);
        if (access === "write" || access === "update") addAssigned(node.object, name);
        else isOpen ||= name !== null && DEFINERS.has(name);
        break;
      }
      default:
        strings.add(staticKeyValue(node) ?? "");
    }
    for (const field of visitorKeys[node.type] ?? []) {
      const children = (node as unknown as Record<string, Node | (Node | null)[] | null>)[field];
      for (const child of [children].flat()) if (child) nodes.push(child);
    }
  }
  if (isOpen) for (const text of strings) keys.add(text);
  const given = { keys, assigned, isOpen };
  givenByFile.set(ast, given);
  return given;
}

export const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(["window", "globalThis", "self"]);

function staticPropertyName(node: Node, computed: boolean): string | null {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

const wrappers = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/** The expression inside syntax that does not change its value. */
export function unwrap(node: Node): Node {
  let inner = node;
  while (wrappers.has(inner.type) && "expression" in inner) inner = inner.expression as Node;
  return inner;
}

/** The expression inside the outermost layer of such syntax. */
export function innerExpression(node: Node): Node | undefined {
  return wrappers.has(node.type) && "expression" in node ? (node.expression as Node) : undefined;
}

/** What the code around an expression does with the place that the expression names. */
export type Access = "read" | "write" | "update" | "delete" | "typeof";

export function accessOf(node: Node): Access {
  const { parent } = node as Rule.Node;
  switch (parent?.type) {
    case "AssignmentExpression":
      if (parent.left !== node) return "read";
      return parent.operator === "=" ? "write" : "update";
    case "UpdateExpression":
      return "update";
    case "UnaryExpression":
      return parent.operator === "delete" || parent.operator === "typeof"
        ? parent.operator
        : "read";
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return parent.left === node ? "write" : "read";
    case "ArrayPattern":
    case "RestElement":
      return "write";
    case "MemberExpression":
      // The name of a member stands for the member.
      return parent.property === node && !parent.computed ? accessOf(parent) : "read";
    case "Property":
      return parent.value === node && parent.parent.type === "ObjectPattern" ? "write" : "read";
    default:
      return parent && unwrap(parent) !== parent ? accessOf(parent) : "read";
  }
}

/** Whether `delete` or `typeof` gets the variable or the member itself, which needs nothing. */
export function isOnlyTested(node: Node): boolean {
  if (node.type !== "Identifier" && node.type !== "MemberExpression") return false;
  const access = accessOf(node);
  return access === "delete" || access === "typeof";
}

/** Whether the place needs the member. An assignment needs a setter. */
export function isMemberUse(node: Node, hasSetter: () => boolean): boolean {
  return accessOf(node) === "write" ? hasSetter() : !isOnlyTested(node);
}

/** The TypeScript syntax that becomes JavaScript. The rest describes types. */
const RUNTIME_SYNTAX: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSEnumBody",
  "TSEnumDeclaration",
  "TSEnumMember",
  "TSExportAssignment",
  "TSExternalModuleReference",
  "TSImportEqualsDeclaration",
  "TSInstantiationExpression",
  "TSModuleBlock",
  "TSModuleDeclaration",
  "TSNonNullExpression",
  "TSParameterProperty",
  "TSQualifiedName",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/** Whether TypeScript erases the node. */
export function isTypeSyntax({ type }: { readonly type: string }): boolean {
  return type.startsWith("TS") && !RUNTIME_SYNTAX.has(type);
}

/** What each variable stands for, so that a chain of variables is followed once. */
const valueSources = new WeakMap<Scope.Variable, Node | null>();

/** Follows type assertions, and variables that are set only once, to the expression behind them. */
export function getValueSource(node: Node, sourceCode: SourceCode): Node {
  const links: Scope.Variable[] = [];
  let source = unwrap(node);
  while (source.type === "Identifier") {
    const { variable, holder } = bindingOf(source, sourceCode);
    if (!variable || holder === "object") break;
    let value = valueSources.get(variable);
    if (value === undefined) {
      value = readOnlyValue(variable);
      valueSources.set(variable, null);
      if (value) links.push(variable);
    }
    if (!value) {
      // The variables of a cycle stand for nothing else and keep no value.
      if (links.includes(variable)) links.length = links.indexOf(variable);
      break;
    }
    source = unwrap(value);
  }
  for (const link of links) valueSources.set(link, source);
  return source;
}

/** The value of a variable that only its declaration sets. */
function readOnlyValue({ defs, references }: Scope.Variable): Node | null {
  const [definition] = defs;
  if (defs.length !== 1 || definition.type !== "Variable") return null;
  const { id, init } = definition.node;
  if (id.type !== "Identifier" || references.some((use) => use.isWrite() && !use.init)) return null;
  return init ?? null;
}

function literalString(node: Node): string | null {
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked ?? null;
  return staticPropertyName(node, true);
}

function staticKeyValue(key: Node): string | null {
  const node = unwrap(key);
  if (node.type === "Literal" && typeof node.value === "number") return String(node.value);
  return literalString(node);
}

/** The name that a key spells, without the values of variables. */
function spelledKey(key: Node, computed: boolean): string | null {
  return !computed && key.type === "Identifier" ? key.name : staticKeyValue(key);
}

/** The one `const` declaration of a name that ends before the use, if that is what the name has. */
function constantDefinition(node: Identifier, { variable, holder }: Binding) {
  if (!variable || holder === "object") return null;
  if (variable.scope.type === "switch" || variable.defs.length !== 1) return null;
  const [definition] = variable.defs;
  if (definition.type !== "Variable" || definition.parent.kind !== "const") return null;
  const { id, init, range } = definition.node;
  if (!init || !range || !node.range || range[1] > node.range[0]) return null;
  return { id, init, variable, declaration: definition.parent };
}

/** Whether TypeScript syntax declares the type of a variable. Parsers can set the field to undefined. */
export function isAnnotated(id: Node): boolean {
  return "typeAnnotation" in id && id.typeAnnotation !== undefined;
}

/** Whether a JSDoc comment declares the type of a variable, at its name or before the statement. */
function hasTypeComment(
  id: Node,
  declaration: VariableDeclaration,
  sourceCode: SourceCode,
): boolean {
  const { parent } = declaration as VariableDeclaration & Rule.NodeParentExtension;
  return [id, parent.type === "ExportNamedDeclaration" ? parent : declaration]
    .flatMap((node) => sourceCode.getCommentsBefore(node))
    .some(({ value }) => /^\*.*@type\b/s.test(value));
}

/** The value of an unannotated `const`, whose declared type is only what its value shows. */
export function getInferredInitializer(node: Node, sourceCode: SourceCode): Node | undefined {
  const reference = unwrap(node);
  if (reference.type !== "Identifier") return;
  const constant = constantDefinition(reference, bindingOf(reference, sourceCode));
  if (
    constant?.id.type !== "Identifier" ||
    isAnnotated(constant.id) ||
    hasTypeComment(constant.id, constant.declaration, sourceCode)
  )
    return;
  return constant.init;
}

/** The `const` declaration of a name in the function that reads it. */
function localConst(node: Identifier, sourceCode: SourceCode) {
  const definition = constantDefinition(node, bindingOf(node, sourceCode));
  if (definition?.id.type !== "Identifier") return null;
  const { variableScope } = sourceCode.getScope(node);
  return definition.variable.scope.variableScope === variableScope ? definition : null;
}

export function getStaticMemberName(node: Node, sourceCode: SourceCode): string | null {
  const member = unwrap(node);
  if (member.type !== "MemberExpression") return null;
  return getStaticPropertyName(member.property, member.computed, sourceCode);
}

export function getCalleeName(callee: Node, sourceCode: SourceCode): string | null {
  const node = unwrap(callee);
  return node.type === "Identifier" ? node.name : getStaticMemberName(node, sourceCode);
}

export function getStaticPropertyName(
  property: Node,
  computed: boolean,
  sourceCode: SourceCode,
): string | null {
  if (property.type !== "Identifier")
    return computed ? staticKeyValue(property) : staticPropertyName(property, computed);
  if (!computed) return property.name;
  const local = localConst(property, sourceCode);
  return local && staticKeyValue(local.init);
}

/** The name that an identifier, a member or a property of a pattern reads. */
export function getReadName(node: Node, sourceCode: SourceCode): string | null {
  return node.type === "Property"
    ? getStaticPropertyName(node.key, node.computed, sourceCode)
    : getCalleeName(node, sourceCode);
}

export interface GlobalPath {
  /** The property names from the global object, such as `["URL", "parse"]`. */
  readonly names: readonly string[];
  /** Every place that reads a part of the path. */
  readonly reads: readonly Node[];
  /** Whether a part of the path goes through a `const`. */
  readonly isAlias?: boolean;
}

/** One step from an expression toward a global: the expression behind it, and what is read there. */
interface PathStep {
  readonly source: Node;
  readonly member?: { readonly name: string; readonly read: Node };
  /** The `const` that the step goes through. */
  readonly variable?: Scope.Variable;
}

function memberStep(property: Node, computed: boolean, read: Node, sourceCode: SourceCode) {
  const name = getStaticPropertyName(property, computed, sourceCode);
  return name === null ? null : { name, read };
}

function nextStep(node: Node, sourceCode: SourceCode): PathStep | null {
  if (node.type === "MemberExpression") {
    const member = memberStep(node.property, node.computed, node, sourceCode);
    return member && { source: unwrap(node.object), member };
  }
  if (node.type !== "Identifier") return null;
  const definition = constantDefinition(node, bindingOf(node, sourceCode));
  if (!definition) return null;
  const { id, variable } = definition;
  const source = unwrap(definition.init);
  if (id.type === "Identifier") return { source, variable };
  if (id.type !== "ObjectPattern") return null;
  const [name] = variable.identifiers;
  const property = id.properties.find((entry) => "value" in entry && entry.value === name);
  if (property?.type !== "Property") return null;
  const member = memberStep(property.key, property.computed, property, sourceCode);
  return member && { source, member, variable };
}

function globalAt(node: Node, sourceCode: SourceCode): GlobalPath | null {
  if (node.type !== "Identifier" || isShadowed(bindingOf(node, sourceCode))) return null;
  return { names: [node.name], reads: [node] };
}

const constantPaths = new WeakMap<Scope.Variable, GlobalPath | null>();

function followPath(first: PathStep, sourceCode: SourceCode): GlobalPath | null {
  const steps = [first];
  let known: GlobalPath | null | undefined;
  let step = nextStep(first.source, sourceCode);
  while (step) {
    known = step.variable && constantPaths.get(step.variable);
    if (known !== undefined) break;
    steps.push(step);
    step = nextStep(step.source, sourceCode);
  }
  if (known === undefined) known = globalAt(steps[steps.length - 1].source, sourceCode);
  if (!known) {
    for (const { variable } of steps) if (variable) constantPaths.set(variable, null);
    return null;
  }
  let { isAlias } = known;
  const [names, reads] = [[...known.names], [...known.reads]];
  for (const { member, variable } of steps.reverse()) {
    if (member) {
      // `window.URL` and `self.window.URL` are the global `URL`.
      if (names.length === 1 && GLOBAL_OBJECT_NAMES.has(names[0])) names.pop();
      names.push(member.name);
      reads.push(member.read);
    }
    if (!variable) continue;
    isAlias = true;
    constantPaths.set(variable, { names: [...names], reads: [...reads], isAlias });
  }
  return { names, reads, isAlias };
}

/** Follows members, `const` aliases and `const` patterns from an expression to a platform global. */
export function getGlobalPath(node: Node, sourceCode: SourceCode): GlobalPath | null {
  return followPath({ source: unwrap(node) }, sourceCode);
}

/** Whether the code spells a path out: no variable, no pattern and no cast is a part of it. */
export function isSpelledOut({ reads, isAlias }: GlobalPath): boolean {
  return (
    !isAlias &&
    reads.every(
      (read, at) => at === 0 || (read.type === "MemberExpression" && read.object === reads[at - 1]),
    )
  );
}

/** The path that a property of an object pattern reads from its source. */
export function getPatternPath(
  property: { key: Node; computed: boolean } & Node,
  source: Node,
  sourceCode: SourceCode,
): GlobalPath | null {
  const member = memberStep(property.key, property.computed, property, sourceCode);
  return member && followPath({ source: unwrap(source), member }, sourceCode);
}

/** Whether an expression names a platform global directly. */
export function isGlobalBaseNotShadowed(
  context: Rule.RuleContext,
  node: Node,
  baseName: string,
): boolean {
  const { sourceCode } = context;
  if (getCalleeName(node, sourceCode) !== baseName) return false;
  const path = getGlobalPath(node, sourceCode);
  return !!path && !path.isAlias && path.names.length === 1;
}

const undeclaredNames = new WeakMap<Scope.Scope, ReadonlySet<string>>();

export function usesGlobal(sourceCode: SourceCode, name: string): boolean {
  const scope = sourceCode.scopeManager.globalScope;
  if (!scope) return false;
  const variable = scope.set.get(name);
  if (variable?.defs.length === 0 && variable.references.length > 0) return true;
  return hasThroughReference(scope, name);
}

/** Whether a reference here or in a nested scope needs a binding outside this scope. */
function hasThroughReference(scope: Scope.Scope, name: string): boolean {
  let names = undeclaredNames.get(scope);
  if (!names) {
    names = new Set(scope.through.map(({ identifier }) => identifier.name));
    undeclaredNames.set(scope, names);
  }
  return names.has(name);
}

/** Whether some expression of the file can be the global, by its name or as in `window.name`. */
export function mayReadGlobal(sourceCode: SourceCode, name: string): boolean {
  return [name, ...GLOBAL_OBJECT_NAMES].some((it) => usesGlobal(sourceCode, it));
}

export function getMemberPropertyNode(node: Node): Node | null {
  const member = unwrap(node);
  return member.type === "MemberExpression" ? member.property : null;
}

/** The number of arguments that a spread of an expression gives, if that is known. */
export type SpreadLength = (spread: SpreadElement) => number | undefined;

export function argumentAt(
  call: CallExpression | NewExpression,
  index: number,
  spreadLength?: SpreadLength,
  customIterator?: (spread: SpreadElement) => boolean,
): Node | null | undefined {
  let position = 0;
  for (const argument of call.arguments) {
    if (argument.type !== "SpreadElement") {
      if (position++ === index) return argument;
      continue;
    }
    const array = unwrap(argument.argument);
    if (array.type === "ArrayExpression") {
      if (customIterator?.(argument)) return;
      for (const item of array.elements) {
        if (item?.type === "SpreadElement") return;
        if (position++ === index) return item;
      }
      continue;
    }
    const length = spreadLength?.(argument);
    if (length === undefined || index < position + length) return;
    position += length;
  }
}

/** The string the file supplies, including a literal in a local const. */
export function getConstantString(node: Node, sourceCode: SourceCode): string | null {
  return literalString(optionLiteral(node, sourceCode));
}

export function getConstantStringArg(
  call: CallExpression | NewExpression,
  index: number,
  sourceCode: SourceCode,
): string | null {
  const argument = argumentAt(call, index);
  return argument ? getConstantString(argument, sourceCode) : null;
}

export function getCallObjectArg(
  call: CallExpression | NewExpression,
  index: number,
  spreadLength?: SpreadLength,
): ObjectExpression | null {
  const argument = argumentAt(call, index, spreadLength);
  const object = argument && unwrap(argument);
  return object?.type === "ObjectExpression" ? object : null;
}

function isSingleUseConst(
  node: Identifier,
  variable: Scope.Variable | null | undefined,
  sourceCode: SourceCode,
) {
  const def = variable?.defs[0];
  if (
    !variable ||
    def?.type !== "Variable" ||
    def.parent.kind !== "const" ||
    variable.scope.type === "global" ||
    !variable.scope.isStrict ||
    variable.references.some((ref) => !ref.init && ref.identifier !== node) ||
    hasThroughReference(variable.scope, "eval")
  )
    return false;
  const ancestors = sourceCode.getAncestors(def.parent);
  return ancestors[ancestors.length - 1]?.type !== "ExportNamedDeclaration";
}

export function getMethodOptions(
  call: CallExpression,
  index: number,
  sourceCode: SourceCode,
): ObjectExpression | null {
  const given = argumentAt(call, index);
  let options = given && unwrap(given);
  if (options?.type === "Identifier") {
    const local = localConst(options, sourceCode);
    if (!local || !isSingleUseConst(options, local.variable, sourceCode)) return null;
    options = unwrap(local.init);
  }
  return options?.type === "ObjectExpression" ? options : null;
}

function isUndefined(value: Node): boolean {
  const node = unwrap(value);
  return (
    (node.type === "Identifier" && node.name === "undefined") ||
    (node.type === "UnaryExpression" && node.operator === "void")
  );
}

/** Nullish and other falsy values select different operands of ?? and ||. */
function literalCondition(node: Node, sourceCode: SourceCode) {
  if (node.type === "Literal") {
    if ("regex" in node) return "truthy";
    if (node.value === null) return "bigint" in node ? undefined : "nullish";
    return node.value ? "truthy" : "falsy";
  }
  if (node.type === "ObjectExpression" || node.type === "ArrayExpression") return "truthy";
  if (node.type === "UnaryExpression" && node.operator === "void") return "nullish";
  if (
    node.type === "Identifier" &&
    node.name === "undefined" &&
    !isShadowed(bindingOf(node, sourceCode))
  )
    return "nullish";
  const text = literalString(node);
  if (text !== null) return text ? "truthy" : "falsy";
}

/** Follow branches selected by the written value, never by an asserted type. */
export function spreadSource(value: Node, sourceCode: SourceCode): Node {
  let node = optionLiteral(value, sourceCode);
  while (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
    const left = optionLiteral(
      node.type === "ConditionalExpression" ? node.test : node.left,
      sourceCode,
    );
    let test = left;
    let negated = false;
    while (test.type === "UnaryExpression" && test.operator === "!") {
      // Even an unknown boolean is never nullish.
      if (node.type === "LogicalExpression" && node.operator === "??") return left;
      negated = !negated;
      test = optionLiteral(test.argument, sourceCode);
    }
    const result = literalCondition(test, sourceCode);
    if (!result) break;
    const truthy = (result === "truthy") !== negated;
    if (node.type === "ConditionalExpression") {
      node = optionLiteral(truthy ? node.consequent : node.alternate, sourceCode);
    } else {
      if (node.operator === "&&" && !truthy) return left;
      if (node.operator === "||" && truthy) return left;
      if (node.operator === "??" && result !== "nullish") return left;
      node = optionLiteral(node.right, sourceCode);
    }
  }
  return node;
}

/** A conditional spread can only obscure an earlier value if a branch could supply this key. */
function spreadProperty(
  argument: Node,
  name: string,
  exact: boolean,
  sourceCode: SourceCode,
): Property | null | undefined {
  const source = spreadSource(argument, sourceCode);
  if (source.type === "ObjectExpression") return lastProperty(source, name, exact, sourceCode);
  if (!exact) return;

  const pending: Node[] = [source];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === "ConditionalExpression") {
      pending.push(
        spreadSource(node.consequent, sourceCode),
        spreadSource(node.alternate, sourceCode),
      );
    } else if (node.type === "LogicalExpression") {
      // A short-circuiting && supplies a falsy value.
      if (node.operator !== "&&") pending.push(spreadSource(node.left, sourceCode));
      pending.push(spreadSource(node.right, sourceCode));
    } else if (node.type === "ObjectExpression") {
      if (lastProperty(node, name, true, sourceCode) !== undefined) return null;
    } else if (
      node.type === "ArrayExpression" ||
      node.type === "Literal" ||
      node.type === "TemplateLiteral" ||
      node.type === "UnaryExpression"
    ) {
      // Of these, only strings and arrays can contribute enumerable keys, all of them indices.
      if (/^\d+$/.test(name)) return null;
    } else if (
      node.type !== "Identifier" ||
      node.name !== "undefined" ||
      isShadowed(bindingOf(node, sourceCode))
    ) {
      return null;
    }
  }
}

/**
 * The last property that supplies a key. An unknown spread or computed name can change an exact
 * value (null), while a literal with no such property (undefined) leaves the earlier value alone.
 */
function lastProperty(
  object: ObjectExpression,
  name: string,
  exact: boolean,
  sourceCode: SourceCode,
): Property | null | undefined {
  let setter: Property | undefined;
  for (let index = object.properties.length - 1; index >= 0; index--) {
    const property = object.properties[index];
    if (property.type === "SpreadElement") {
      const copied = spreadProperty(property.argument, name, exact, sourceCode);
      if (copied || (exact && copied === null)) return setter ?? copied;
      continue;
    }
    const key = getStaticPropertyName(unwrap(property.key), property.computed, sourceCode);
    if (
      exact &&
      key === null &&
      property.computed &&
      optionLiteral(property.key, sourceCode).type !== "Literal"
    )
      return null;
    if (key !== name) continue;
    // Defining a setter keeps an earlier getter, but replaces a data property.
    if (property.kind === "get") return property;
    if (property.kind === "init") return setter ?? property;
    setter = property;
  }
  return setter;
}

function isPrimitiveLiteral(node: Node): boolean {
  return (node.type === "Literal" && !("regex" in node)) || literalString(node) !== null;
}

/** A local const keeps a primitive value. Its arrays and objects can still change. */
function optionLiteral(value: Node, sourceCode: SourceCode): Node {
  const node = unwrap(value);
  if (node.type !== "Identifier") return node;
  const local = localConst(node, sourceCode);
  if (!local) return node;
  const init = unwrap(local.init);
  return isPrimitiveLiteral(init) ? init : node;
}

function optionValue(
  object: ObjectExpression,
  key: string,
  sourceCode: SourceCode,
): Node | undefined {
  const property = finalObjectProperty(object, key, sourceCode);
  if (property?.kind === "init" && !property.method)
    return optionLiteral(property.value, sourceCode);
}

/**
 * Whether an object sets an option. The last value of a key counts, and built-ins treat `undefined`
 * as absent. An unknown object that is spread later can only take the option away by setting it so.
 */
export function objectHasKey(
  object: ObjectExpression,
  key: string,
  sourceCode: SourceCode,
): boolean {
  const property = lastProperty(object, key, false, sourceCode);
  return !!property && property.kind !== "set" && !isUndefined(property.value);
}

export function objectHasKeyWithValues(
  object: ObjectExpression,
  config: { key: string; values?: string[] },
  sourceCode: SourceCode,
): boolean {
  if (!config.values?.length) return !!lastProperty(object, config.key, false, sourceCode);
  const value = optionValue(object, config.key, sourceCode);
  const text = value && literalString(value);
  return text != null && config.values.includes(text);
}

export function objectHasKnownDefinedKey(
  object: ObjectExpression,
  key: string,
  sourceCode: SourceCode,
): boolean {
  const value = optionValue(object, key, sourceCode);
  return !!value && isPrimitiveLiteral(value);
}

export function objectHasName(
  object: ObjectExpression,
  key: string,
  sourceCode: SourceCode,
): boolean {
  const value = optionValue(object, key, sourceCode);
  return !!value && !!literalString(value);
}

/** Spreading other values into an array cannot remove an element that the file supplies. */
export function objectArrayIncludes(
  object: ObjectExpression,
  { key, value }: { key: string; value: string },
  sourceCode: SourceCode,
): boolean {
  const array = optionValue(object, key, sourceCode);
  if (array?.type !== "ArrayExpression") return false;
  const arrays = [array];
  for (const items of arrays) {
    for (const element of items.elements) {
      if (element?.type === "SpreadElement") {
        const spread = unwrap(element.argument);
        if (spread.type === "ArrayExpression") arrays.push(spread);
      } else if (element && getConstantString(element, sourceCode) === value) return true;
    }
  }
  return false;
}

export function finalObjectProperty(
  object: ObjectExpression,
  name: string,
  sourceCode: SourceCode,
): Property | undefined {
  return lastProperty(object, name, true, sourceCode) ?? undefined;
}
