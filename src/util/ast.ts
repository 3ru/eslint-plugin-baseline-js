import type { Rule, Scope, SourceCode } from "eslint";
import type {
  CallExpression,
  Identifier,
  NewExpression,
  Node,
  ObjectExpression,
  Property,
} from "estree";
import type { GlobalPath } from "../baseline/types";

export function isWithScopeActive(sourceCode: SourceCode, scope: Scope.Scope, node: Node): boolean {
  if (scope.type !== "with") return false;
  if (scope.block.type !== "WithStatement") return true;
  return scope.block.object !== node && !sourceCode.getAncestors(node).includes(scope.block.object);
}

/** Built-in globals have no definitions; explicit declarations shadow them. */
export function isGlobalNotShadowed(
  context: Rule.RuleContext,
  name: string,
  reference: Node,
): boolean {
  let scope: Scope.Scope | null = context.sourceCode.getScope(reference);
  while (scope) {
    if (isWithScopeActive(context.sourceCode, scope, reference)) return false;
    const variable = scope.set.get(name);
    if (variable) return scope.type === "global" && variable.defs.length === 0;
    scope = scope.upper;
  }
  return true;
}

export const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(["window", "globalThis", "self"]);

function staticPropertyName(node: Node, computed: boolean): string | null {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

export function stripChain(node: Node): Node {
  return node.type === "ChainExpression" ? node.expression : node;
}

const TRANSPARENT_NODES: ReadonlySet<string> = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/** Follows type assertions, and variables that are set only once, to the expression behind them. */
export function getValueSource(node: Node, sourceCode: SourceCode): Node {
  const seen = new Set<Node>();
  let current = node;
  while (!seen.has(current)) {
    seen.add(current);
    if (TRANSPARENT_NODES.has(current.type)) {
      current = (current as Node & { expression: Node }).expression;
    } else if (current.type === "Identifier") {
      current = getOnlyValue(current, sourceCode) ?? current;
    }
  }
  return current;
}

const onlyValues = new WeakMap<Scope.Variable, Node | null>();

function getOnlyValue(node: Identifier, sourceCode: SourceCode): Node | null {
  let scope: Scope.Scope | null = sourceCode.getScope(node);
  while (scope && !scope.set.has(node.name)) scope = scope.upper;
  const variable = scope?.set.get(node.name);
  if (!variable) return null;
  let value = onlyValues.get(variable);
  if (value === undefined) {
    value = readOnlyValue(variable);
    onlyValues.set(variable, value);
  }
  return value;
}

function readOnlyValue({ defs, references }: Scope.Variable): Node | null {
  const [definition] = defs;
  if (defs.length !== 1 || definition.type !== "Variable") return null;
  const { id, init } = definition.node;
  if (id.type !== "Identifier" || references.some((use) => use.isWrite() && !use.init)) return null;
  return init ?? null;
}

function staticKeyValue(node: Node): string | null {
  if (node.type === "Literal" && typeof node.value === "number") return String(node.value);
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked ?? null;
  return staticPropertyName(node, true);
}

function localConst(node: Identifier, sourceCode: SourceCode) {
  const use = node.range;
  if (!use) return null;
  let scope: Scope.Scope | null = sourceCode.getScope(node);
  const { variableScope } = scope;
  while (scope?.variableScope === variableScope) {
    if (isWithScopeActive(sourceCode, scope, node)) return null;
    const variable = scope.set.get(node.name);
    if (variable) {
      if (scope.type === "switch" || variable.defs.length !== 1) return null;
      const [definition] = variable.defs;
      if (definition.type !== "Variable" || definition.parent.kind !== "const") return null;
      const { id, init, range: declaration } = definition.node;
      if (id.type !== "Identifier" || !init || !declaration || declaration[1] > use[0]) return null;
      return { init, variable };
    }
    scope = scope.upper;
  }
  return null;
}

export function getStaticMemberName(node: Node, sourceCode: SourceCode): string | null {
  const member = stripChain(node);
  if (member.type !== "MemberExpression") return null;
  return getStaticPropertyName(member.property, member.computed, sourceCode);
}

export function getCalleeName(callee: Node, sourceCode: SourceCode): string | null {
  const node = stripChain(callee);
  return node.type === "Identifier" ? node.name : getStaticMemberName(node, sourceCode);
}

export function getStaticPropertyName(
  property: Node,
  computed: boolean,
  sourceCode: SourceCode,
): string | null {
  if (!computed) return staticPropertyName(property, false);
  if (property.type !== "Identifier") return staticKeyValue(property);
  const local = localConst(property, sourceCode);
  return local && staticKeyValue(local.init);
}

function globalObjectRoot(node: Node, sourceCode: SourceCode): string | null {
  let current = stripChain(node);
  while (current.type === "MemberExpression") {
    const name = getStaticMemberName(current, sourceCode);
    if (name === null || !GLOBAL_OBJECT_NAMES.has(name)) return null;
    current = stripChain(current.object);
  }
  return current.type === "Identifier" && GLOBAL_OBJECT_NAMES.has(current.name)
    ? current.name
    : null;
}

function globalBaseRoot(node: Node, baseName: string, sourceCode: SourceCode): string | null {
  const base = stripChain(node);
  if (base.type === "Identifier" && base.name === baseName) return baseName;
  if (baseName === "window") {
    const root = globalObjectRoot(base, sourceCode);
    if (root !== null) return root;
  }
  if (base.type !== "MemberExpression") return null;
  const name = getStaticMemberName(base, sourceCode);
  const dot = baseName.lastIndexOf(".");
  if (name !== baseName.slice(dot + 1)) return null;
  return dot === -1
    ? globalObjectRoot(base.object, sourceCode)
    : globalBaseRoot(base.object, baseName.slice(0, dot), sourceCode);
}

export function isGlobalBaseNotShadowed(
  context: Rule.RuleContext,
  node: Node,
  baseName: string,
  reference: Node,
): boolean {
  const root = globalBaseRoot(node, baseName, context.sourceCode);
  return root !== null && isGlobalNotShadowed(context, root, reference);
}

/** Every reference to a name that the file does not declare. */
export function getGlobalReferences(sourceCode: SourceCode): readonly Scope.Reference[] {
  const scope = sourceCode.scopeManager.globalScope;
  if (!scope) return [];
  const builtIns = scope.variables.filter((variable) => variable.defs.length === 0);
  return [...scope.through, ...builtIns.flatMap((variable) => variable.references)];
}

const assignedGlobals = new WeakMap<SourceCode, ReadonlySet<string>>();

/** The globals that the file assigns, as in `navigation = ...` or `window.navigation = ...`. */
function getAssignedGlobals(sourceCode: SourceCode): ReadonlySet<string> {
  const known = assignedGlobals.get(sourceCode);
  if (known) return known;
  const names = new Set<string>();
  for (const reference of getGlobalReferences(sourceCode)) {
    const { name, parent } = reference.identifier as Identifier & Rule.NodeParentExtension;
    if (reference.isWrite()) names.add(name);
    if (!GLOBAL_OBJECT_NAMES.has(name) || parent.type !== "MemberExpression") continue;
    if (parent.parent.type !== "AssignmentExpression" || parent.parent.left !== parent) continue;
    const property = getStaticMemberName(parent, sourceCode);
    if (property !== null) names.add(property);
  }
  assignedGlobals.set(sourceCode, names);
  return names;
}

/**
 * The path of an expression that starts at a global, without the global object in front of it:
 * `document.body` for `window.document.body`. The global object itself is `window`, or `self` when
 * the name can also mean a worker's scope.
 */
export function getGlobalPath(context: Rule.RuleContext, node: Node): GlobalPath | null {
  const path: string[] = [];
  let current = stripChain(node);
  while (current.type === "MemberExpression") {
    const name = getStaticMemberName(current, context.sourceCode);
    if (name === null) return null;
    path.unshift(name);
    current = stripChain(current.object);
  }
  if (current.type !== "Identifier" || !isGlobalNotShadowed(context, current.name, node))
    return null;
  path.unshift(current.name);
  const start = path.findIndex((name) => !GLOBAL_OBJECT_NAMES.has(name));
  const globals = start < 0 ? path : path.slice(0, start + 1);
  const assigned = getAssignedGlobals(context.sourceCode);
  if (globals.some((name) => assigned.has(name))) return null;
  if (start >= 0) return path.slice(start).join(".");
  return path.includes("window") ? "window" : "self";
}

export function getMemberPropertyNode(node: Node): Node | null {
  const member = stripChain(node);
  return member.type === "MemberExpression" ? member.property : null;
}

function argumentAt(call: CallExpression | NewExpression, index: number) {
  let position = 0;
  for (const argument of call.arguments) {
    if (argument.type !== "SpreadElement") {
      if (position++ === index) return argument;
      continue;
    }
    if (argument.argument.type !== "ArrayExpression") return;
    for (const item of argument.argument.elements) {
      if (item?.type === "SpreadElement") return;
      if (position++ === index) return item;
    }
  }
}

/** The value of a string argument, also through a `const` of the same function. */
export function getConstantStringArg(
  call: CallExpression | NewExpression,
  index: number,
  sourceCode: SourceCode,
): string | null {
  const argument = argumentAt(call, index);
  return argument ? getStaticPropertyName(argument, true, sourceCode) : null;
}

export function getCallStringArg(
  call: CallExpression | NewExpression,
  index: number,
): string | null {
  const argument = argumentAt(call, index);
  return argument?.type === "Literal" && typeof argument.value === "string" ? argument.value : null;
}

export function getCallObjectArg(
  call: CallExpression | NewExpression,
  index: number,
): ObjectExpression | null {
  const argument = argumentAt(call, index);
  return argument?.type === "ObjectExpression" ? argument : null;
}

export function isSingleUseConst(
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
    variable.scope.through.some((ref) => ref.identifier.name === "eval")
  )
    return false;
  const ancestors = sourceCode.getAncestors(def.parent);
  return ancestors[ancestors.length - 1]?.type !== "ExportNamedDeclaration";
}

function singleUseObject(argument: Identifier, sourceCode: SourceCode) {
  const local = localConst(argument, sourceCode);
  return local?.init.type === "ObjectExpression" &&
    isSingleUseConst(argument, local.variable, sourceCode)
    ? local.init
    : null;
}

export function getLocalProperty(node: Node, key: string, sourceCode: SourceCode) {
  if (node.type !== "Identifier") return;
  const object = singleUseObject(node, sourceCode);
  if (!object) return;
  const property = finalObjectProperty(object, key);
  if (property?.kind === "init") return property.value;
}

export function getMethodOptions(
  call: CallExpression,
  index: number,
  sourceCode: SourceCode,
): ObjectExpression | null {
  const argument = argumentAt(call, index);
  if (argument?.type === "ObjectExpression") return argument;
  if (argument?.type !== "Identifier") return null;
  const init = singleUseObject(argument, sourceCode);
  if (!init) return null;
  return init.properties.every(
    (item) =>
      item.type === "Property" &&
      item.kind === "init" &&
      !item.computed &&
      item.value.type === "Literal",
  )
    ? init
    : null;
}

function isUndefined(node: Node): boolean {
  return (
    (node.type === "Identifier" && node.name === "undefined") ||
    (node.type === "UnaryExpression" && node.operator === "void")
  );
}

function valuesOfKey(object: ObjectExpression, key: string): Node[] {
  return object.properties.flatMap((property) =>
    property.type === "Property" && staticPropertyName(property.key, property.computed) === key
      ? property.value
      : [],
  );
}

/** An option that is written as `undefined` counts as absent, as built-ins treat it. */
export function objectHasKey(object: ObjectExpression, key: string): boolean {
  return valuesOfKey(object, key).some((value) => !isUndefined(value));
}

export function objectHasKeyWithValues(
  object: ObjectExpression,
  config: { key: string; values?: string[] },
): boolean {
  if (!config.values?.length) return valuesOfKey(object, config.key).length > 0;
  const value = finalObjectProperty(object, config.key)?.value;
  return value?.type === "Literal" && config.values.includes(String(value.value));
}

export function objectHasKnownDefinedKey(object: ObjectExpression, key: string): boolean {
  const property = finalObjectProperty(object, key);
  return (
    property?.kind === "init" &&
    !property.method &&
    property.value.type === "Literal" &&
    !("regex" in property.value)
  );
}

export function objectHasName(object: ObjectExpression, key: string): boolean {
  const value = finalObjectProperty(object, key)?.value;
  return value?.type === "Literal" && typeof value.value === "string" && value.value !== "";
}

export function finalObjectProperty(object: ObjectExpression, name: string): Property | undefined {
  for (let index = object.properties.length - 1; index >= 0; index--) {
    const property = object.properties[index];
    if (property.type !== "Property") return;
    const key = staticPropertyName(property.key, property.computed);
    if (key === null && property.computed && property.key.type !== "Literal") return;
    if (key === name) return property;
  }
}
