import type { Rule, Scope, SourceCode } from "eslint";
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

function isWrite(node: Node, parent: Node) {
  return (
    (parent.type === "AssignmentExpression" && parent.left === node) ||
    (parent.type === "UnaryExpression" && parent.operator === "delete") ||
    parent.type === "UpdateExpression"
  );
}

function unstableGlobals(sourceCode: SourceCode) {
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
    while (
      GLOBAL_OBJECT_NAMES.has(root) &&
      parent?.type === "MemberExpression" &&
      parent.object === value
    ) {
      root = getStaticMemberName(parent, sourceCode) ?? root;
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
      if (key === "prototype") {
        if (next?.type === "MemberExpression" && next.object === parent) {
          const host = ancestors.pop();
          if (!host || !isWrite(next, host)) continue;
        }
      } else {
        if (!next || !isWrite(parent, next)) continue;
        if (key !== null && root === "document" && key !== "createElement") continue;
        if (key !== null && root === "Object" && key !== "assign" && key !== "defineProperty")
          continue;
      }
    } else if (
      (parent.type === "UnaryExpression" && parent.operator !== "delete") ||
      (parent.type === "NewExpression" && parent.callee === value) ||
      (parent.type === "CallExpression" && parent.callee === value)
    )
      continue;
    modified.add(root);
  }
  return modified;
}

export interface NativeMethods {
  isLibraryMethod(node: Node, owner: string): boolean;
  isPrototypeMethod(node: Node, prop: string): boolean;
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
    modified ??= unstableGlobals(sourceCode);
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

  function fresh(node: Node, prop: string) {
    if (
      node.type === "CallExpression" &&
      node.arguments.length === 1 &&
      intrinsic(node, "createElement")
    )
      return (
        /^[a-z][a-z0-9]*$/i.test(getCallStringArg(node, 0) ?? "") &&
        methods.isPrototypeMethod(node, prop)
      );
    if (node.type === "NewExpression" && node.callee.type === "Identifier")
      return (
        isGlobalBaseNotShadowed(context, node.callee, node.callee.name, node) &&
        methods.isPrototypeMethod(node, prop) &&
        !globalMayChange(node.callee.name)
      );
    return node.type === "ArrayExpression" && methods.isPrototypeMethod(node, prop);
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

  function isRead(ref: Scope.Reference, prop: string | undefined) {
    if ("isValueReference" in ref && !ref.isValueReference) return true;
    if (ref.init || ref.identifier.type !== "Identifier") return true;
    if (ref.isWrite()) return false;
    const [parent, host] = parents(ref.identifier);
    if (isTypeQuery(parent)) return true;
    if (
      parent.type === "BinaryExpression" &&
      parent.operator === "in" &&
      parent.right === ref.identifier
    )
      return true;
    if (parent.type === "MemberExpression") {
      if (host.type === "CallExpression" && host.callee === parent)
        return getStaticMemberName(parent, sourceCode) === prop;
      return !isWrite(parent, host);
    }
    if (parent.type === "SpreadElement" && host.type === "ObjectExpression") return true;
    return (
      parent.type === "CallExpression" &&
      ((parent.arguments[0] !== ref.identifier && intrinsic(parent, "assign")) ||
        !!spreadArguments(parent)?.includes(ref.identifier))
    );
  }

  const effects = new Map<Scope.Variable, Map<string | undefined, Scope.Reference[]>>();
  function changes(variable: Scope.Variable, prop: string | undefined) {
    let cache = effects.get(variable);
    if (!cache) {
      cache = new Map();
      effects.set(variable, cache);
    }
    let result = cache.get(prop);
    if (!result) {
      result = variable.references.filter((ref) => !isRead(ref, prop));
      cache.set(prop, result);
    }
    return result;
  }

  return { binding, initializer, parents, intrinsic, fresh, spreadArguments, changes };
}
