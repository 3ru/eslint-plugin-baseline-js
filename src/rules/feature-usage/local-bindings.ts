import type { Rule, Scope } from "eslint";
import type { CallExpression, Identifier, Node } from "estree";
import {
  GLOBAL_OBJECT_NAMES,
  getCallStringArg,
  getStaticMemberName,
  getStaticPropertyName,
  isGlobalBaseNotShadowed,
} from "../../util/ast";

function isTypeQuery(node: { type: string }) {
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

function unstableGlobals(context: Rule.RuleContext) {
  const { sourceCode } = context;
  const modified = new Map<string, Set<string | null>>();
  const global = sourceCode.scopeManager.globalScope;
  const pending = [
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
    let value: Node = ref.identifier;
    let parent = ancestors.pop();
    while (parent?.type === "MemberExpression" && parent.object === value) {
      const key = getStaticMemberName(parent, sourceCode);
      if (GLOBAL_OBJECT_NAMES.has(root) && key) root = key;
      else if (key !== "prototype") break;
      value = parent;
      parent = ancestors.pop();
    }
    if (!parent || isTypeQuery(parent)) continue;
    if (parent.type === "VariableDeclarator" && parent.init === value) {
      if (
        parent.id.type === "ObjectPattern" &&
        parent.id.properties.every((entry) => {
          if (entry.type !== "Property") return false;
          const key = getStaticPropertyName(entry.key, entry.computed, sourceCode);
          return key !== null && key !== "prototype";
        })
      )
        continue;
      if (parent.id.type === "Identifier") {
        const [alias] = sourceCode.getDeclaredVariables(parent);
        const end = parent.range?.[1];
        if (
          alias?.defs.length === 1 &&
          end !== undefined &&
          alias.references.every((use) => use.init || (use.identifier.range?.[0] ?? 0) >= end)
        ) {
          for (const use of alias.references) pending.push({ ref: use, name: root });
          continue;
        }
      }
    }
    let key: string | null = null;
    if (parent.type === "MemberExpression" && parent.object === value) {
      key = getStaticMemberName(parent, sourceCode);
      let next = ancestors.pop();
      while (next?.type === "MemberExpression" && next.object === parent) {
        parent = next;
        next = ancestors.pop();
      }
      if (!next) continue;
      if (next.type === "CallExpression" && next.arguments[0] === parent) {
        const name = getStaticMemberName(next.callee, sourceCode);
        if (name !== "defineProperty" && name !== "defineProperties" && name !== "assign") continue;
      } else if (!isWrite(parent, next, ancestors.pop())) continue;
    } else if (
      parent.type === "BinaryExpression" ||
      (parent.type === "UnaryExpression" && parent.operator !== "delete") ||
      (parent.type === "NewExpression" && parent.callee === value) ||
      (parent.type === "CallExpression" &&
        (parent.callee === value ||
          (parent.arguments[0] === value &&
            parent.callee.type === "MemberExpression" &&
            getStaticMemberName(parent.callee, sourceCode) === "get" &&
            isGlobalBaseNotShadowed(context, parent.callee.object, "Reflect", parent))))
    )
      continue;
    const properties = modified.get(root);
    if (properties) properties.add(key);
    else modified.set(root, new Set([key]));
  }
  return modified;
}

export type BindingEffect = { ref: Scope.Reference } & (
  | { kind: "escape" }
  | { kind: "call" | "write"; key: string | null }
);

export interface NativeMethods {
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
      value = init;
      if (!fixed) break;
    }
    return value;
  }

  function parents(node: Node) {
    const path = sourceCode.getAncestors(node);
    return [path[path.length - 1], path[path.length - 2], path[path.length - 3]];
  }

  let modified: ReturnType<typeof unstableGlobals> | undefined;
  function globalMayChange(name: string, key: string) {
    modified ??= unstableGlobals(context);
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
    const callee = dom ? call.callee : initializer(call.callee, true);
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
      const [parent, host, container] = parents(ref.identifier);
      if (isTypeQuery(parent)) continue;
      if (
        parent.type === "BinaryExpression" &&
        parent.operator === "in" &&
        parent.right === ref.identifier
      )
        continue;
      if (parent.type === "MemberExpression" && parent.object === ref.identifier) {
        const call = host.type === "CallExpression" && host.callee === parent;
        if (call || isWrite(parent, host, container))
          result.push({
            ref,
            kind: call ? "call" : "write",
            key: getStaticMemberName(parent, sourceCode),
          });
        continue;
      }
      if (parent.type === "SpreadElement" && host.type === "ObjectExpression") continue;
      if (
        parent.type === "CallExpression" &&
        ((parent.arguments[0] !== ref.identifier && intrinsic(parent, "assign")) ||
          spreadArguments(parent)?.includes(ref.identifier))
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
