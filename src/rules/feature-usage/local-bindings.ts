import type { Rule, Scope } from "eslint";
import type { CallExpression, Identifier, Node } from "estree";
import {
  GLOBAL_OBJECT_NAMES,
  getCallStringArg,
  getStaticMemberName,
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
  const modified = new Set<string>();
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
    if (
      parent.type === "VariableDeclarator" &&
      parent.init === value &&
      parent.id.type === "Identifier"
    ) {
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
    if (parent.type === "MemberExpression" && parent.object === value) {
      const next = ancestors.pop();
      const key = getStaticMemberName(parent, sourceCode);
      if (!next || !isWrite(parent, next, ancestors.pop())) continue;
      if (key !== null && root === "document" && key !== "createElement") continue;
      if (key !== null && root === "Object" && key !== "assign" && key !== "defineProperty")
        continue;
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
    modified.add(root);
  }
  return modified;
}

export interface NativeMethods {
  isLibraryMethod(node: Node, owner: string): boolean;
  prototypeMethod(
    node: Node,
    prop: string,
    mayChange: (name: string) => boolean,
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
      if (variable?.defs.length !== 1) return;
      const [def] = variable.defs;
      if (fixed) {
        if (variable.references.some((ref) => ref.isWrite() && !ref.init)) return;
        if (def.type === "FunctionName" || def.type === "ClassName") return def.node;
      }
      const init =
        def.type === "Variable" && def.node.id.type === "Identifier" ? def.node.init : undefined;
      if (!init?.range || !value.range || init.range[1] > value.range[0]) return;
      value = init;
      if (!fixed) break;
    }
    return value;
  }

  function parents(node: Node) {
    const path = sourceCode.getAncestors(node);
    return [path[path.length - 1], path[path.length - 2], path[path.length - 3]];
  }

  let modified: Set<string> | undefined;
  function globalMayChange(name: string) {
    modified ??= unstableGlobals(context);
    return modified.has(name);
  }

  function intrinsic(call: CallExpression, name: "assign" | "defineProperty" | "createElement") {
    const dom = name === "createElement";
    const root = dom ? "document" : "Object";
    const callee = dom ? call.callee : initializer(call.callee, true);
    return (
      callee?.type === "MemberExpression" &&
      getStaticMemberName(callee, sourceCode) === name &&
      isGlobalBaseNotShadowed(context, callee.object, root, callee) &&
      methods.isLibraryMethod(callee, dom ? "Document" : "ObjectConstructor") &&
      !globalMayChange(root)
    );
  }

  function freshMethod(node: Node, prop: string) {
    if (node.type === "CallExpression") {
      if (
        node.arguments.length !== 1 ||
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

  type Effect = { ref: Scope.Reference; call: string | null };
  const effects = new Map<Scope.Variable, Effect[]>();

  function changes(variable: Scope.Variable) {
    const cached = effects.get(variable);
    if (cached) return cached;
    const result: Effect[] = [];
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
      if (parent.type === "MemberExpression") {
        if (host.type === "CallExpression" && host.callee === parent) {
          result.push({ ref, call: getStaticMemberName(parent, sourceCode) });
          continue;
        }
        if (!isWrite(parent, host, container)) continue;
      }
      if (parent.type === "SpreadElement" && host.type === "ObjectExpression") continue;
      if (
        parent.type === "CallExpression" &&
        ((parent.arguments[0] !== ref.identifier && intrinsic(parent, "assign")) ||
          spreadArguments(parent)?.includes(ref.identifier))
      )
        continue;
      result.push({ ref, call: null });
    }
    effects.set(variable, result);
    return result;
  }

  return { binding, initializer, parents, intrinsic, freshMethod, spreadArguments, changes };
}
