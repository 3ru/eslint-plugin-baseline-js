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

export function isWithScopeActive(sourceCode: SourceCode, scope: Scope.Scope, node: Node): boolean {
  if (scope.type !== "with") return false;
  if (scope.block.type !== "WithStatement") return true;
  return scope.block.object !== node && !sourceCode.getAncestors(node).includes(scope.block.object);
}

interface Binding {
  readonly variable?: Scope.Variable;
  readonly scope?: Scope.Scope;
  /** Whether the function that reads the name declares it. */
  readonly isLocal?: boolean;
}

/** The variable that a name reads. Null if the object of a `with` statement may have the name. */
function resolveName(node: Identifier, sourceCode: SourceCode): Binding | null {
  let scope: Scope.Scope | null = sourceCode.getScope(node);
  const { variableScope } = scope;
  for (; scope; scope = scope.upper) {
    if (isWithScopeActive(sourceCode, scope, node)) return null;
    const variable = scope.set.get(node.name);
    if (variable) return { variable, scope, isLocal: scope.variableScope === variableScope };
  }
  return {};
}

/** Built-in globals have no definitions. Explicit declarations shadow them. */
function isUnshadowed({ variable, scope }: Binding): boolean {
  return !variable || (scope?.type === "global" && variable.defs.length === 0);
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
    const variable = resolveName(source, sourceCode)?.variable;
    if (!variable) break;
    let value = valueSources.get(variable);
    if (value === undefined) {
      value = readOnlyValue(variable);
      // The variables of a cycle stand for nothing else.
      valueSources.set(variable, null);
      if (value) links.push(variable);
    }
    if (!value) break;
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

function staticKeyValue(node: Node): string | null {
  if (node.type === "Literal" && typeof node.value === "number") return String(node.value);
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked ?? null;
  return staticPropertyName(node, true);
}

/** The one `const` declaration of a name that ends before the use, if that is what the name has. */
function constantDefinition(node: Identifier, binding: Binding | null) {
  const { variable, scope, isLocal } = binding ?? {};
  if (!variable || scope?.type === "switch" || variable.defs.length !== 1) return null;
  const [definition] = variable.defs;
  if (definition.type !== "Variable" || definition.parent.kind !== "const") return null;
  const { id, init, range } = definition.node;
  if (!init || !range || !node.range || range[1] > node.range[0]) return null;
  return { id, init, variable, isLocal, declaration: definition.parent };
}

/** What the name in an expression holds, if one `const` declares it. */
function getConstantValue(node: Node, sourceCode: SourceCode) {
  const reference = unwrap(node);
  if (reference.type !== "Identifier") return null;
  const definition = constantDefinition(reference, resolveName(reference, sourceCode));
  return definition?.id.type === "Identifier" ? { ...definition, id: definition.id } : null;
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
    .some(({ value }) => /^\*[^]*@type\b/.test(value));
}

/** The value of an unannotated `const`, whose declared type is only what its value shows. */
export function getInferredInitializer(node: Node, sourceCode: SourceCode): Node | undefined {
  const constant = getConstantValue(node, sourceCode);
  if (
    !constant ||
    isAnnotated(constant.id) ||
    hasTypeComment(constant.id, constant.declaration, sourceCode)
  )
    return;
  return constant.init;
}

function localConst(node: Identifier, sourceCode: SourceCode) {
  const definition = constantDefinition(node, resolveName(node, sourceCode));
  return definition?.isLocal && definition.id.type === "Identifier" ? definition : null;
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
  if (!computed) return staticPropertyName(property, false);
  if (property.type !== "Identifier") return staticKeyValue(property);
  const local = localConst(property, sourceCode);
  return local && staticKeyValue(local.init);
}

export interface GlobalPath {
  /** The property names from the global object, such as `["URL", "parse"]`. */
  readonly names: readonly string[];
  /** Every place that reads a part of the path. */
  readonly reads: readonly Node[];
  /** Whether a part of the path goes through a `const`. */
  readonly isAlias?: boolean;
}

/** The paths of `const` initializers, so that a chain of aliases is followed once. */
const constantPaths = new WeakMap<Node, GlobalPath | null>();

function getConstantPath(init: Node, sourceCode: SourceCode): GlobalPath | null {
  const links: Node[] = [];
  let end = init;
  while (!constantPaths.has(end)) {
    links.push(end);
    const target = getConstantValue(end, sourceCode);
    if (!target) break;
    end = target.init;
  }
  const known = constantPaths.get(end);
  const path = known === undefined ? getGlobalPath(end, sourceCode) : known;
  for (const link of links) constantPaths.set(link, path);
  return path && { ...path, isAlias: true };
}

/** Follows members, `const` aliases and `const` patterns from an expression to a platform global. */
export function getGlobalPath(node: Node, sourceCode: SourceCode): GlobalPath | null {
  const reference = unwrap(node);
  if (reference.type === "MemberExpression") {
    const name = getStaticMemberName(reference, sourceCode);
    return name === null ? null : extendPath(reference.object, name, reference, sourceCode);
  }
  if (reference.type !== "Identifier") return null;
  const binding = resolveName(reference, sourceCode);
  if (!binding) return null;
  const definition = constantDefinition(reference, binding);
  if (definition?.id.type === "Identifier") return getConstantPath(definition.init, sourceCode);
  if (definition?.id.type === "ObjectPattern") {
    const [name] = definition.variable.identifiers;
    const property = definition.id.properties.find(
      (entry) => "value" in entry && entry.value === name,
    );
    if (property?.type !== "Property") return null;
    const path = getPatternPath(property, definition.init, sourceCode);
    return path && { ...path, isAlias: true };
  }
  if (!isUnshadowed(binding)) return null;
  return { names: [reference.name], reads: [reference] };
}

/** The path that a property of an object pattern reads from its source. */
export function getPatternPath(
  property: { key: Node; computed: boolean } & Node,
  source: Node,
  sourceCode: SourceCode,
): GlobalPath | null {
  const name = getStaticPropertyName(property.key, property.computed, sourceCode);
  return name === null ? null : extendPath(source, name, property, sourceCode);
}

function extendPath(object: Node, name: string, read: Node, sourceCode: SourceCode) {
  const path = getGlobalPath(object, sourceCode);
  if (!path) return null;
  // `window.URL` and `self.window.URL` are the global `URL`.
  const [root] = path.names;
  const isOfGlobalObject = path.names.length === 1 && GLOBAL_OBJECT_NAMES.has(root);
  const names = isOfGlobalObject ? [name] : [...path.names, name];
  return { ...path, names, reads: [...path.reads, read] };
}

/** Whether an expression names a platform global directly. */
export function isGlobalBaseNotShadowed(
  context: Rule.RuleContext,
  node: Node,
  baseName: string,
): boolean {
  const path = getGlobalPath(node, context.sourceCode);
  return !!path && !path.isAlias && path.names.length === 1 && path.names[0] === baseName;
}

/** Every reference to a name that the file does not declare. */
export function getGlobalReferences(sourceCode: SourceCode): readonly Scope.Reference[] {
  const scope = sourceCode.scopeManager.globalScope;
  if (!scope) return [];
  const builtIns = scope.variables.filter((variable) => variable.defs.length === 0);
  return [...scope.through, ...builtIns.flatMap((variable) => variable.references)];
}

export function getMemberPropertyNode(node: Node): Node | null {
  const member = unwrap(node);
  return member.type === "MemberExpression" ? member.property : null;
}

/** The number of arguments that a spread of an expression gives, if that is known. */
export type SpreadLength = (spread: SpreadElement) => number | undefined;

function argumentAt(
  call: CallExpression | NewExpression,
  index: number,
  spreadLength?: SpreadLength,
): Node | null | undefined {
  let position = 0;
  for (const argument of call.arguments) {
    if (argument.type !== "SpreadElement") {
      if (position++ === index) return argument;
      continue;
    }
    const array = unwrap(argument.argument);
    if (array.type === "ArrayExpression") {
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
    variable.scope.through.some((ref) => ref.identifier.name === "eval")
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
