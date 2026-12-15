import type { Rule, Scope } from "eslint";
import type { CallExpression, Identifier, Node, ObjectExpression, Property } from "estree";
import { getCallObjectArg, getCallStringArg, getStaticMemberName } from "../../util/ast";
import { createLocalBindings, type NativeMethods } from "./local-bindings";

type Value = "local" | "unknown" | { kind: "native"; receiver: Node };
type Declared =
  | { kind: "declared"; source: Node; assign?: CallExpression }
  | { kind: "declared"; source?: never; assign: CallExpression };
type PropertyState =
  | Declared
  | typeof untracked
  | { kind: "invalid" }
  | {
      kind: "known";
      value: Value;
      own?: { enumerable: boolean; writable: boolean };
    };

const untracked = { kind: "untracked" } as const;
const invalid = { kind: "invalid" } as const;
const absent = { kind: "known", value: "local" } as const;

const maxProjectionSteps = 64;
const wrappers = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

function unwrap(node: Node): Node {
  while ("expression" in node && typeof node.expression === "object" && wrappers.has(node.type))
    node = node.expression;
  return node;
}

function propertyName(property: Property) {
  if (!property.computed && property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
}

function literalValue(node: Node): Value {
  return node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "Literal"
    ? "local"
    : "unknown";
}

function data(value: Value, enumerable = true, writable = true) {
  return { kind: "known" as const, value, own: { enumerable, writable } };
}

export function createMemberProjection(context: Rule.RuleContext, methods: NativeMethods) {
  const { sourceCode } = context;
  const { binding, initializer, parents, intrinsic, fresh, spreadArguments, changes } =
    createLocalBindings(context, methods);

  return function project(receiver: Node, prop: string | undefined): Value | Declared {
    let remaining = maxProjectionSteps;

    function bindsMember(node: Node, variable: Scope.Variable) {
      if (
        node.type !== "CallExpression" ||
        node.arguments.length !== 1 ||
        node.callee.type !== "MemberExpression" ||
        getStaticMemberName(node.callee, sourceCode) !== "bind"
      )
        return false;
      const method = node.callee.object;
      const same = (value: Node) => value.type === "Identifier" && binding(value) === variable;
      return (
        method.type === "MemberExpression" &&
        getStaticMemberName(method, sourceCode) === prop &&
        same(method.object) &&
        same(node.arguments[0])
      );
    }

    function defined(
      current: PropertyState,
      call: CallExpression,
      variable: Scope.Variable,
    ): PropertyState {
      if (getCallStringArg(call, 1) !== prop || !intrinsic(call, "defineProperty")) return invalid;
      const descriptor = getCallObjectArg(call, 2);
      if (!descriptor || current.kind === "invalid") return invalid;
      const next =
        current.kind === "known" && current.own
          ? { ...current, own: { ...current.own } }
          : data("unknown", false, false);
      for (const property of descriptor.properties) {
        if (property.type !== "Property" || property.kind !== "init") return invalid;
        const name = propertyName(property);
        const rhs = property.value;
        if (name === "value") {
          next.value =
            current.kind === "known" && current !== absent && bindsMember(rhs, variable)
              ? current.value
              : literalValue(rhs);
        } else if (rhs.type !== "Literal" || typeof rhs.value !== "boolean") return invalid;
        else if (name === "enumerable" || name === "writable") next.own[name] = rhs.value;
        else if (name !== "configurable") return invalid;
      }
      return next;
    }

    function variableValue(node: Identifier, until: number): PropertyState {
      const variable = binding(node);
      const init = initializer(node);
      if (!variable || !init) return untracked;

      if (variable.scope.variableScope !== sourceCode.getScope(node).variableScope) return invalid;
      let state = read(init, until);
      let consumed = 0;
      const safeCall = state.kind === "known" && typeof state.value !== "object" ? undefined : prop;
      const effects = changes(variable, safeCall);
      remaining -= effects.length;
      if (remaining < 0) return invalid;
      for (const ref of effects) {
        if (ref.identifier === node) continue;
        if (
          ref.from.variableScope !== variable.scope.variableScope ||
          ref.identifier.type !== "Identifier" ||
          !ref.identifier.range
        )
          return invalid;
        const [start] = ref.identifier.range;
        if (start >= until || start < consumed) continue;
        const [parent, host, block] = parents(ref.identifier);
        if (
          parent.type === "VariableDeclarator" &&
          parent.init === ref.identifier &&
          parent.id.type === "Identifier" &&
          sourceCode.getDeclaredVariables(parent).every((alias) => !changes(alias, safeCall).length)
        )
          continue;
        if (
          parent.type !== "CallExpression" ||
          parent.arguments[0] !== ref.identifier ||
          host.type !== "ExpressionStatement" ||
          (block.type !== "Program" && block.type !== "BlockStatement") ||
          ref.from !== variable.scope ||
          !parent.range ||
          parent.range[1] > until
        )
          return invalid;
        state = defined(state, parent, variable);
        if (state.kind === "invalid") return invalid;
        consumed = parent.range[1];
      }
      return state;
    }

    function spread(
      target: PropertyState,
      source: Node,
      until: number,
      assign?: CallExpression,
    ): PropertyState {
      const incoming = read(source, until);
      if (incoming.kind === "known" && !incoming.own?.enumerable) return target;
      if (target.kind === "invalid") return invalid;
      if (incoming.kind === "invalid")
        return target.kind === "untracked" && assign ? { kind: "declared", assign } : invalid;
      if (target.kind !== "known" || incoming.kind !== "known") {
        const initial = initializer(source);
        const original = !initial || initial.type === "ObjectExpression" ? source : initial;
        return { kind: "declared", source: original, assign };
      }
      if (target.own?.writable === false) return invalid;
      return data(incoming.value, target.own?.enumerable);
    }

    function literal(object: ObjectExpression): PropertyState {
      let state: PropertyState = absent;
      if (prop === undefined) return untracked;
      for (const property of object.properties) {
        if (property.type === "SpreadElement") {
          state = spread(state, property.argument, property.range?.[1] ?? 0);
          continue;
        }
        const name = propertyName(property);
        if (name === undefined || name === "__proto__" || property.kind !== "init") return invalid;
        if (name === prop) state = data(literalValue(property.value));
      }
      return state;
    }

    function read(input: Node, until: number): PropertyState {
      if (--remaining < 0) return invalid;
      const node = unwrap(input);
      if (node.type === "Identifier") return variableValue(node, until);
      if (node.type === "ObjectExpression") return literal(node);
      if (prop !== undefined && fresh(node, prop))
        return { kind: "known", value: { kind: "native", receiver: node } };
      if (node.type === "NewExpression") {
        const cls = initializer(node.callee, true);
        if (
          cls?.type === "ClassDeclaration" &&
          !cls.superClass &&
          cls.body.body.every(
            (field) =>
              field.type === "MethodDefinition" && field.kind === "method" && !field.computed,
          )
        )
          return absent;
      }
      if (node.type !== "CallExpression") return untracked;
      const assign = intrinsic(node, "assign") ? node : undefined;
      if (prop === undefined || node.arguments.some((arg) => arg.type === "SpreadElement"))
        return assign ? { kind: "declared", assign } : untracked;
      const sources = assign ? node.arguments.slice(1) : spreadArguments(node);
      if (!sources) return untracked;
      const target = assign?.arguments[0];
      let state = target ? read(target, until) : absent;
      for (const source of sources) state = spread(state, source, node.range?.[1] ?? until, assign);
      return state;
    }

    const result = read(receiver, receiver.range?.[1] ?? 0);
    if (remaining < 0 || result.kind === "invalid" || result.kind === "untracked") return "unknown";
    return result.kind === "declared" ? result : result.value;
  };
}
