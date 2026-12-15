import type { Rule, Scope } from "eslint";
import type { CallExpression, Identifier, Node } from "estree";
import {
  GLOBAL_OBJECT_NAMES,
  getCallStringArg,
  getLocalProperty,
  getStaticMemberName,
  getStaticPropertyName,
  isGlobalBaseNotShadowed,
} from "../../util/ast";

const wrappers = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

export function unwrap(node: Node): Node {
  while ("expression" in node && typeof node.expression === "object" && wrappers.has(node.type))
    node = node.expression;
  return node;
}

function outerExpression(node: Node, ancestors: Node[]): Node {
  while (ancestors.length) {
    const parent = ancestors[ancestors.length - 1];
    if (!wrappers.has(parent.type) || !("expression" in parent) || parent.expression !== node)
      break;
    node = parent;
    ancestors.pop();
  }
  return node;
}

function isTypeQuery(node: { type: string }, ancestors: Node[]) {
  for (let i = ancestors.length; node.type === "TSQualifiedName" && i > 0; ) node = ancestors[--i];
  return node.type === "TSTypeQuery";
}

function isWrite(node: Node, parent: Node, container: Node | undefined) {
  return (
    ((parent.type === "AssignmentExpression" ||
      parent.type === "AssignmentPattern" ||
      parent.type === "ForOfStatement" ||
      parent.type === "ForInStatement") &&
      parent.left === node) ||
    parent.type === "ArrayPattern" ||
    parent.type === "RestElement" ||
    (parent.type === "Property" && parent.value === node && container?.type === "ObjectPattern") ||
    (parent.type === "UnaryExpression" && parent.operator === "delete") ||
    parent.type === "UpdateExpression"
  );
}

function constantResult(node: Node) {
  return (
    node.type === "Literal" ||
    (node.type === "ArrayExpression" &&
      node.elements.every((entry) => entry === null || entry.type === "Literal"))
  );
}

export function returnsConstant(node: Node) {
  if (node.type !== "FunctionExpression" && node.type !== "ArrowFunctionExpression") return false;
  if (node.params.some((param) => param.type !== "Identifier")) return false;
  const { body } = node;
  if (body.type !== "BlockStatement") return constantResult(body);
  if (body.body.length === 0) return true;
  const [first] = body.body;
  return (
    body.body.length === 1 &&
    first.type === "ReturnStatement" &&
    !!first.argument &&
    constantResult(first.argument)
  );
}

const inspections = new Set([
  "Array.isArray",
  "Object.getOwnPropertyDescriptor",
  "Object.getOwnPropertyDescriptors",
  "Object.getOwnPropertyNames",
  "Object.getOwnPropertySymbols",
  "Object.hasOwn",
  "Object.is",
  "Object.isExtensible",
  "Object.isFrozen",
  "Object.isSealed",
  "Object.keys",
  "Reflect.get",
  "Reflect.getOwnPropertyDescriptor",
  "Reflect.has",
  "Reflect.isExtensible",
  "Reflect.ownKeys",
]);

const getPrototype = Symbol("getPrototypeOf");
type GlobalRoot = string | typeof getPrototype;

function globalProperty(root: GlobalRoot, key: string) {
  if (root === getPrototype) return;
  if (GLOBAL_OBJECT_NAMES.has(root)) return key;
  if ((root === "Object" || root === "Reflect") && key === "getPrototypeOf") return getPrototype;
  if (key === "prototype") return root;
}

function unstableGlobals(
  context: Rule.RuleContext,
  prototypeOwner: (instance: Node) => string | undefined,
) {
  const { sourceCode } = context;
  const modified = new Map<string, Set<string | null>>();
  const reads: { owner: string; method: string; target: string }[] = [];
  function record(name: string, key: string | null) {
    const properties = modified.get(name);
    if (properties) properties.add(key);
    else modified.set(name, new Set([key]));
  }

  function recordCall(root: string, value: Node, call: CallExpression, parent: Node | undefined) {
    const { callee, arguments: args } = call;
    if (callee === value) return;
    if (callee.type !== "MemberExpression") return record(root, null);
    const method = getStaticMemberName(callee, sourceCode);
    const owner = ["Object", "Reflect", "Array"].find((name) =>
      isGlobalBaseNotShadowed(context, callee.object, name, callee),
    );
    if (!owner) {
      const local = method && getLocalProperty(callee.object, method, sourceCode);
      if (local && returnsConstant(local)) return;
      return record(root, null);
    }
    if (method === null) return record(root, null);
    const operation = `${owner}.${method}`;
    if (args[0] !== value && operation !== "Object.is") return record(root, null);
    if (
      inspections.has(operation) ||
      (parent?.type === "ExpressionStatement" &&
        (operation === "Object.getPrototypeOf" ||
          operation === "Reflect.getPrototypeOf" ||
          operation === "Object.create"))
    ) {
      reads.push({ owner, method, target: root });
      return;
    }
    if (owner === "Array") return record(root, null);
    if (method === "defineProperty") {
      const descriptor = args[2];
      if (
        descriptor?.type !== "ObjectExpression" ||
        descriptor.properties.some(
          (entry) =>
            entry.type !== "Property" ||
            entry.computed ||
            getStaticPropertyName(entry.key, false, sourceCode) === "set",
        )
      )
        return record(root, null);
      return record(root, getCallStringArg(call, 1));
    }
    if (owner !== "Object" || method !== "assign") return record(root, null);
    for (const source of args.slice(1)) {
      if (source.type !== "ObjectExpression") return record(root, null);
      for (const entry of source.properties) {
        if (entry.type !== "Property" || entry.kind !== "init") return record(root, null);
        record(root, getStaticPropertyName(entry.key, entry.computed, sourceCode));
      }
    }
  }

  const global = sourceCode.scopeManager.globalScope;
  const pending: { ref: Scope.Reference; name: GlobalRoot }[] = [
    ...(global?.through ?? []),
    ...(global?.variables.flatMap((variable) => variable.references) ?? []),
  ].map((ref) => ({ ref, name: ref.identifier.name }));

  for (const { ref, name } of pending) {
    if (
      ref.init ||
      ref.identifier.type !== "Identifier" ||
      ("isValueReference" in ref && !ref.isValueReference)
    )
      continue;
    const ancestors = sourceCode.getAncestors(ref.identifier);
    let root = name;
    let value = outerExpression(ref.identifier, ancestors);
    let parent = ancestors.pop();
    while (parent) {
      if (parent.type === "MemberExpression" && parent.object === value) {
        const key = getStaticMemberName(parent, sourceCode);
        const property = key ? globalProperty(root, key) : undefined;
        if (!property) break;
        root = property;
      } else if (
        root === getPrototype &&
        parent.type === "CallExpression" &&
        parent.callee === value
      ) {
        const instance = parent.arguments[0];
        const owner = instance && prototypeOwner(instance);
        if (!owner) break;
        root = owner;
      } else break;
      value = outerExpression(parent, ancestors);
      parent = ancestors.pop();
    }
    if (!parent || isTypeQuery(parent, ancestors)) continue;
    if (parent.type === "VariableDeclarator" && parent.init === value) {
      const { id, range } = parent;
      const aliases = sourceCode.getDeclaredVariables(parent);
      function follow(alias: Scope.Variable | undefined, name: GlobalRoot) {
        if (
          !range ||
          alias?.defs.length !== 1 ||
          alias.references.some(
            (use) =>
              !use.init &&
              use.from.variableScope === alias.scope.variableScope &&
              (use.identifier.range?.[0] ?? 0) < range[1],
          )
        )
          return false;
        for (const use of alias.references) pending.push({ ref: use, name });
        return true;
      }
      if (id.type === "Identifier" && follow(aliases[0], root)) continue;
      if (
        id.type === "ObjectPattern" &&
        id.properties.every((entry) => {
          if (entry.type !== "Property") return false;
          const key = getStaticPropertyName(entry.key, entry.computed, sourceCode);
          if (key === null || key === "prototype") return false;
          const property = globalProperty(root, key);
          if (!property) return true;
          const variable =
            entry.value.type === "Identifier"
              ? aliases[0]?.scope.set.get(entry.value.name)
              : undefined;
          if (!follow(variable, property) && property !== getPrototype) record(property, null);
          return true;
        })
      )
        continue;
    }
    if (root === getPrototype) continue;
    let key: string | null = null;
    if (parent.type === "MemberExpression" && parent.object === value) {
      key = getStaticMemberName(parent, sourceCode);
      parent = outerExpression(parent, ancestors);
      let next = ancestors.pop();
      while (next?.type === "MemberExpression" && next.object === parent) {
        parent = outerExpression(next, ancestors);
        next = ancestors.pop();
      }
      if (!next) continue;
      if (next.type === "CallExpression" && next.arguments[0] === parent) {
        const name = getStaticMemberName(next.callee, sourceCode);
        if (name !== "defineProperty" && name !== "defineProperties" && name !== "assign") continue;
      } else if (!isWrite(parent, next, ancestors.pop())) continue;
    } else if (parent.type === "CallExpression") {
      recordCall(root, value, parent, ancestors.pop());
      continue;
    } else if (
      ((parent.type === "ClassExpression" || parent.type === "ClassDeclaration") &&
        parent.superClass === value) ||
      parent.type === "ExpressionStatement" ||
      ("test" in parent && parent.test === value) ||
      parent.type === "BinaryExpression" ||
      (parent.type === "UnaryExpression" && parent.operator !== "delete") ||
      (parent.type === "NewExpression" && parent.callee === value)
    )
      continue;
    record(root, key);
  }
  for (const { owner, method, target } of reads) {
    const changes = modified.get(owner);
    if (changes?.has(method) || changes?.has(null)) record(target, null);
  }
  return modified;
}

export type BindingEffect = { ref: Scope.Reference } & (
  | { kind: "escape" }
  | { kind: "call" | "write"; key: string | null }
);

export interface NativeMethods {
  prototypeOwner(instance: Node): string | undefined;
  isLibraryMethod(node: Node, owner: string, name: string): boolean;
  prototypeMethod(
    node: Node,
    prop: string,
    mayChange: (name: string, key: string) => boolean,
  ): "native" | "modified" | undefined;
}

export function createLocalBindings(context: Rule.RuleContext, methods: NativeMethods) {
  const { sourceCode } = context;
  const references = new Map<
    Scope.Scope,
    Map<Scope.Reference["identifier"], Scope.Variable | null>
  >();
  function binding(node: Identifier) {
    const scope = sourceCode.getScope(node);
    let locals = references.get(scope);
    if (!locals) {
      locals = new Map(scope.references.map((ref) => [ref.identifier, ref.resolved]));
      references.set(scope, locals);
    }
    return locals.get(node);
  }

  function initializer(node: Node, fixed = false): Node | undefined {
    let value = node;
    while (value.type === "Identifier") {
      const variable = binding(value);
      if (fixed && !variable?.defs.length) return value;
      if (variable?.defs.length !== 1) return;
      const [def] = variable.defs;
      if (fixed) {
        if (variable.references.some((ref) => ref.isWrite() && !ref.init)) return;
        if (def.type === "FunctionName" || def.type === "ClassName") return def.node;
      }
      if (def.type !== "Variable") return;
      const { id, init } = def.node;
      if (!init?.range || !value.range || init.range[1] > value.range[0]) return;
      if (id.type !== "Identifier") return fixed ? value : undefined;
      if (!fixed) return init;
      value = unwrap(init);
    }
    return value;
  }

  function parents(node: Node) {
    const path = sourceCode.getAncestors(node);
    return [path[path.length - 1], path[path.length - 2], path[path.length - 3]];
  }

  let modified: ReturnType<typeof unstableGlobals> | undefined;
  function globalMayChange(name: string, key: string) {
    modified ??= unstableGlobals(context, (instance) =>
      methods.prototypeOwner(initializer(unwrap(instance), true) ?? instance),
    );
    const changes = modified.get(name);
    return !!changes && (changes.has(null) || changes.has(key));
  }

  function destructuredBase(node: Identifier, name: string) {
    const def = binding(node)?.defs[0];
    if (def?.type !== "Variable" || def.node.id.type !== "ObjectPattern") return;
    const [property, pattern] = parents(def.name);
    if (
      pattern === def.node.id &&
      property.type === "Property" &&
      property.value === def.name &&
      getStaticPropertyName(property.key, property.computed, sourceCode) === name
    )
      return def.node.init;
  }

  function intrinsic(call: CallExpression, name: "assign" | "defineProperty" | "createElement") {
    const dom = name === "createElement";
    const root = dom ? "document" : "Object";
    let callee = dom ? call.callee : initializer(call.callee, true);
    if (
      !dom &&
      callee?.type === "MemberExpression" &&
      getStaticMemberName(callee, sourceCode) === name
    ) {
      const stored = getLocalProperty(callee.object, name, sourceCode);
      if (stored) callee = initializer(stored, true);
    }
    if (!callee) return false;
    let base: Node | null | undefined;
    if (callee.type === "MemberExpression" && getStaticMemberName(callee, sourceCode) === name)
      base = callee.object;
    else if (!dom && callee.type === "Identifier") base = destructuredBase(callee, name);
    if (!base) return false;
    const object = dom ? base : initializer(base, true);
    return (
      !!object &&
      isGlobalBaseNotShadowed(context, object, root, object) &&
      methods.isLibraryMethod(callee, dom ? "Document" : "ObjectConstructor", name) &&
      !globalMayChange(root, name)
    );
  }

  function freshMethod(node: Node, prop: string) {
    if (node.type === "CallExpression") {
      if (
        node.arguments.length !== 1 ||
        node.arguments[0].type === "SpreadElement" ||
        !/^[a-z][a-z0-9]*$/i.test(getCallStringArg(node, 0) ?? "") ||
        !intrinsic(node, "createElement")
      )
        return;
    } else if (node.type === "NewExpression") {
      if (
        node.callee.type !== "Identifier" ||
        !isGlobalBaseNotShadowed(context, node.callee, node.callee.name, node)
      )
        return;
    } else if (node.type !== "ArrayExpression") return;
    return methods.prototypeMethod(node, prop, globalMayChange);
  }

  function spreadArguments(call: CallExpression): readonly Node[] | undefined {
    const fn = initializer(call.callee, true);
    if (
      fn?.type !== "FunctionDeclaration" &&
      fn?.type !== "ArrowFunctionExpression" &&
      fn?.type !== "FunctionExpression"
    )
      return;
    if (fn.async || fn.generator || !fn.params.every((param) => param.type === "Identifier"))
      return;
    let result: Node = fn.body;
    if (result.type === "BlockStatement") {
      const [statement] = result.body;
      if (result.body.length !== 1 || statement?.type !== "ReturnStatement" || !statement.argument)
        return;
      result = statement.argument;
    }
    if (result.type !== "ObjectExpression") return;
    const positions = new Map(fn.params.map((param, index) => [param.name, index]));
    const sources: Node[] = [];
    for (const property of result.properties) {
      if (property.type !== "SpreadElement" || property.argument.type !== "Identifier") return;
      const index = positions.get(property.argument.name);
      if (index === undefined || !call.arguments[index]) return;
      sources.push(call.arguments[index]);
    }
    return sources;
  }

  const effects = new Map<Scope.Variable, BindingEffect[]>();

  function changes(variable: Scope.Variable) {
    const cached = effects.get(variable);
    if (cached) return cached;
    const result: BindingEffect[] = [];
    for (const ref of variable.references) {
      if (
        ref.init ||
        ref.identifier.type !== "Identifier" ||
        ("isValueReference" in ref && !ref.isValueReference)
      )
        continue;
      const ancestors = sourceCode.getAncestors(ref.identifier);
      const value = outerExpression(ref.identifier, ancestors);
      const parent = ancestors.pop();
      if (!parent || isTypeQuery(parent, ancestors)) continue;
      if (parent.type === "BinaryExpression" && parent.operator === "in" && parent.right === value)
        continue;
      if (parent.type === "MemberExpression" && parent.object === value) {
        const member = outerExpression(parent, ancestors);
        const host = ancestors.pop();
        if (!host) continue;
        const call = host.type === "CallExpression" && host.callee === member;
        if (call || isWrite(member, host, ancestors.pop()))
          result.push({
            ref,
            kind: call ? "call" : "write",
            key: getStaticMemberName(parent, sourceCode),
          });
        continue;
      }
      if (parent.type === "SpreadElement" && ancestors.pop()?.type === "ObjectExpression") continue;
      if (
        parent.type === "CallExpression" &&
        ((parent.arguments[0] !== value && intrinsic(parent, "assign")) ||
          spreadArguments(parent)?.includes(value))
      )
        continue;
      result.push({ ref, kind: "escape" });
    }
    effects.set(variable, result);
    return result;
  }

  return {
    binding,
    initializer,
    parents,
    intrinsic,
    freshMethod,
    spreadArguments,
    changes,
    globalMayChange,
  };
}
