import type { Rule, Scope } from "eslint";
import type {
  CallExpression,
  Identifier,
  Node,
  ObjectExpression,
  SimpleCallExpression,
} from "estree";
import {
  getCallObjectArg,
  getCallStringArg,
  getStaticMemberName,
  getStaticPropertyName,
  isSingleUseConst,
} from "../../util/ast";
import {
  type BindingEffect,
  createLocalBindings,
  type NativeMethods,
  returnsConstant,
  unwrap,
} from "./local-bindings";

type Native = { kind: "native"; receiver: Node };
type Value = "local" | "unknown" | Native;
type StoredValue = Value | "localFunction";
type Declared =
  | { kind: "declared"; source: Node; assign?: CallExpression }
  | { kind: "declared"; source?: never; assign: CallExpression };
type Modified = { kind: "modified"; receiver: Node };
type OwnProperty = {
  kind: "known";
  value: StoredValue;
  own: { enumerable: boolean; writable: boolean };
};
type PropertyState =
  | Modified
  | Declared
  | typeof untracked
  | typeof invalid
  | { kind: "known"; value: "absent" | Native; own?: never }
  | OwnProperty;

const untracked = { kind: "untracked" } as const;
const invalid = { kind: "invalid" } as const;
const absent = { kind: "known", value: "absent" } as const;

const maxProjectionSteps = 64;

function decorated(node: Node) {
  return "decorators" in node && Array.isArray(node.decorators) && node.decorators.length > 0;
}

function literalValue(node: Node): StoredValue {
  if (node.type === "Literal" || returnsConstant(node)) return "local";
  return node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression"
    ? "localFunction"
    : "unknown";
}

function loopContains(node: Node, position: number) {
  return (
    (node.type === "ForOfStatement" ||
      node.type === "ForInStatement" ||
      node.type === "ForStatement" ||
      node.type === "WhileStatement" ||
      node.type === "DoWhileStatement") &&
    node.range &&
    node.range[0] < position &&
    position <= node.range[1]
  );
}

function data(value: StoredValue, enumerable = true, writable = true): OwnProperty {
  return { kind: "known", value, own: { enumerable, writable } };
}

export function createMemberProjection(context: Rule.RuleContext, methods: NativeMethods) {
  const { sourceCode } = context;
  const {
    binding,
    initializer,
    parents,
    intrinsic,
    freshMethod,
    spreadArguments,
    changes,
    globalMayChange,
  } = createLocalBindings(context, methods);

  return function project(receiver: Node, prop: string | undefined): Value | Declared | Modified {
    let remaining = maxProjectionSteps;

    function bindsMember(node: Node, variable: Scope.Variable) {
      if (
        node.type !== "CallExpression" ||
        node.arguments.length !== 1 ||
        node.arguments[0].type !== "Identifier" ||
        binding(node.arguments[0]) !== variable ||
        node.callee.type !== "MemberExpression" ||
        node.callee.object.type !== "MemberExpression" ||
        getStaticMemberName(node.callee, sourceCode) !== "bind" ||
        globalMayChange("Function", "bind")
      )
        return false;
      const first = variable.references.find(({ identifier }) => {
        if (identifier.type !== "Identifier") return false;
        const [access, use] = parents(identifier);
        return (
          access.type === "MemberExpression" &&
          access.object === identifier &&
          getStaticMemberName(access, sourceCode) === prop &&
          !(use.type === "CallExpression" && use.callee === access)
        );
      });
      return first?.identifier === node.callee.object.object;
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
        const name = getStaticPropertyName(property.key, property.computed, sourceCode);
        const rhs = property.value;
        if (name === "value") {
          next.value =
            current.kind === "known" && current.value !== "absent" && bindsMember(rhs, variable)
              ? current.value
              : literalValue(rhs);
        } else if (rhs.type !== "Literal" || typeof rhs.value !== "boolean") return invalid;
        else if (name === "enumerable" || name === "writable") next.own[name] = rhs.value;
        else if (name !== "configurable") return invalid;
      }
      return next;
    }

    function simpleAssignSource(call: CallExpression) {
      if (call.arguments.length !== 2 || !intrinsic(call, "assign")) return;
      const source = call.arguments[1];
      const init = source.type === "Identifier" ? initializer(source) : source;
      if (init?.type !== "ObjectExpression" || init.properties.length !== 1) return;
      const [item] = init.properties;
      if (
        item.type === "Property" &&
        item.kind === "init" &&
        getStaticPropertyName(item.key, item.computed, sourceCode) === prop &&
        literalValue(item.value) === "local"
      )
        return source;
    }

    function ownLocalValue(state: PropertyState) {
      return state.kind === "known" && state.own && state.value === "local" ? state : invalid;
    }

    function previousCopy(
      target: PropertyState,
      call: SimpleCallExpression,
      variable: Scope.Variable,
    ): PropertyState {
      const [member, use, statement] = parents(call);
      if (
        member.type !== "MemberExpression" ||
        member.object !== call ||
        member.optional ||
        getStaticMemberName(member, sourceCode) !== prop ||
        use.type !== "CallExpression" ||
        use.callee !== member ||
        use.optional ||
        use.arguments.length ||
        statement.type !== "ExpressionStatement"
      )
        return invalid;
      const [block] = parents(statement);
      if (
        (block.type !== "BlockStatement" && block.type !== "Program") ||
        !call.range ||
        call.optional ||
        variable.scope.through.some((ref) => ref.identifier.name === "eval")
      )
        return invalid;
      const source = simpleAssignSource(call);
      return source ? ownLocalValue(spread(target, source, call.range[1], call)) : invalid;
    }

    function variableValue(node: Identifier, until: number): PropertyState {
      const variable = binding(node);
      const init = initializer(node);
      if (!variable || !init) return untracked;

      if (variable.scope.variableScope !== sourceCode.getScope(node).variableScope) {
        if (
          init.type !== "CallExpression" ||
          !isSingleUseConst(node, variable, sourceCode) ||
          !simpleAssignSource(init)
        )
          return invalid;
        const [target] = init.arguments;
        if (target.type !== "Identifier" || !isSingleUseConst(target, binding(target), sourceCode))
          return invalid;
        const origin = initializer(target);
        if (prop === undefined || !origin || freshMethod(origin, prop) !== "native") return invalid;
        return ownLocalValue(read(init, until));
      }
      let state = read(init, until);
      let consumed = 0;
      const harmless = (effect: BindingEffect) => {
        if (effect.kind === "escape") return false;
        if (effect.kind === "write")
          return (
            state.kind === "known" &&
            effect.key !== null &&
            effect.key !== "__proto__" &&
            effect.key !== prop
          );
        return (
          effect.key === prop &&
          (state.kind !== "known" || (state.value !== "unknown" && state.value !== "localFunction"))
        );
      };
      const effects = changes(variable);
      remaining -= effects.length;
      if (remaining < 0) return invalid;
      for (const effect of effects) {
        if (harmless(effect)) continue;
        const { ref } = effect;
        if (ref.identifier === node && effect.kind !== "call") continue;
        if (
          ref.from.variableScope !== variable.scope.variableScope ||
          ref.identifier.type !== "Identifier" ||
          !ref.identifier.range
        )
          return invalid;
        const [start] = ref.identifier.range;
        if (start < consumed) continue;
        if (start >= until || ref.identifier === node) {
          if (sourceCode.getAncestors(ref.identifier).some((parent) => loopContains(parent, until)))
            return invalid;
          continue;
        }
        if (node.range && start >= node.range[1]) return invalid;
        const [parent, host, block] = parents(ref.identifier);
        if (
          parent.type === "VariableDeclarator" &&
          parent.init === ref.identifier &&
          parent.id.type === "Identifier" &&
          sourceCode.getDeclaredVariables(parent).every((alias) => changes(alias).every(harmless))
        )
          continue;
        if (
          parent.type !== "CallExpression" ||
          parent.arguments[0] !== ref.identifier ||
          ref.from !== variable.scope ||
          !parent.range ||
          parent.range[1] > until
        )
          return invalid;
        state =
          host.type === "ExpressionStatement" &&
          (block.type === "Program" || block.type === "BlockStatement")
            ? defined(state, parent, variable)
            : previousCopy(state, parent, variable);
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
      if (target.kind === "invalid" || target.kind === "modified") return target;
      if (incoming.kind === "invalid" || incoming.kind === "modified")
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
        const name = getStaticPropertyName(property.key, property.computed, sourceCode);
        if (name === null || name === "__proto__" || property.kind !== "init") return invalid;
        if (name === prop) state = data(literalValue(property.value));
      }
      return state;
    }

    function read(input: Node, until: number): PropertyState {
      if (--remaining < 0) return invalid;
      const node = unwrap(input);
      if (node.type === "Identifier") return variableValue(node, until);
      if (node.type === "ObjectExpression") return literal(node);
      const method = prop === undefined ? undefined : freshMethod(node, prop);
      if (method === "modified") return { kind: "modified", receiver: node };
      if (method === "native") return { kind: "known", value: { kind: "native", receiver: node } };
      if (node.type === "NewExpression") {
        const cls = initializer(node.callee, true);
        if (
          cls?.type === "ClassDeclaration" &&
          !cls.superClass &&
          !decorated(cls) &&
          cls.body.body.every(
            (field) =>
              field.type === "MethodDefinition" &&
              field.kind === "method" &&
              !field.computed &&
              !decorated(field),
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
    if (result.kind === "declared" || result.kind === "modified") return result;
    return result.value === "absent" || result.value === "localFunction" ? "local" : result.value;
  };
}
