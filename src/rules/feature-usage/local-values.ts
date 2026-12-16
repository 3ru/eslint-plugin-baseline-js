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
import { createAssignmentEffects } from "./assignment-effects";
import {
  type BindingEffect,
  createLocalBindings,
  maxProjectionSteps,
  type NativeMethods,
  returnsConstant,
  singleReturn,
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

const descriptorOperations = new Set([
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "__defineGetter__",
  "__defineSetter__",
]);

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

function blockBody(node?: Node) {
  if (node?.type === "BlockStatement" || node?.type === "Program") return node.body;
}

export function createMemberProjection(context: Rule.RuleContext, methods: NativeMethods) {
  const { sourceCode } = context;
  const bindings = createLocalBindings(context, methods);
  let index: ReturnType<typeof createAssignmentEffects> | undefined;
  const assignments = () => (index ??= createAssignmentEffects(context, methods, bindings));
  const {
    binding,
    initializer,
    parents,
    intrinsic,
    freshMethod,
    localCallReturn,
    changes,
    globalMayChange,
    hasEval,
  } = bindings;

  let accessorRisk: boolean | undefined;
  function mayDefineAccessors() {
    accessorRisk ??= sourceCode.scopeManager.scopes.some((scope) =>
      scope.references.some(({ identifier, init }) => {
        if (init || identifier.type !== "Identifier") return false;
        const ancestors = sourceCode.getAncestors(identifier);
        if (identifier.name === "Object" || identifier.name === "Reflect") {
          const member = ancestors[ancestors.length - 1];
          if (member.type !== "MemberExpression" || member.object !== identifier) return true;
          const key = getStaticMemberName(member, sourceCode);
          if (!key || key === "get") return true;
        }
        return ancestors.some(
          (node) =>
            node.type === "MemberExpression" &&
            descriptorOperations.has(getStaticMemberName(node, sourceCode) ?? ""),
        );
      }),
    );
    return accessorRisk;
  }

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
      if (
        current.kind === "known" &&
        typeof current.value === "object" &&
        prop &&
        assignments().resultOfSet(current.value.receiver, prop, call, receiver) === "native"
      )
        return { kind: "modified", receiver: current.value.receiver };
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

    function unusedCallback(ref: Scope.Reference) {
      const { block } = ref.from.variableScope;
      if (block.type === "FunctionDeclaration" && parents(block)[0]?.type === "Program") {
        const [decl] = sourceCode.getDeclaredVariables(block);
        return decl?.scope.type === "module" && decl.references.length === 0;
      }
      if (block.type !== "ArrowFunctionExpression" && block.type !== "FunctionExpression")
        return false;
      const [decl] = parents(block);
      return (
        decl.type === "VariableDeclarator" &&
        decl.init === block &&
        decl.id.type === "Identifier" &&
        isSingleUseConst(decl.id, sourceCode.getDeclaredVariables(decl)[0], sourceCode)
      );
    }

    function stableInitializer(
      node: Node,
      afterObservation?: (ref: Scope.Reference) => boolean,
    ): Node | undefined {
      const aliases = new Map<Scope.Variable, Identifier | undefined>();
      while (node.type === "Identifier") {
        const root = binding(node);
        if (!root || aliases.has(root)) return;
        const [initial] = root.defs;
        if (initial?.type === "FunctionName") {
          const fn = initializer(node, true);
          if (!fn) return;
          node = fn;
          break;
        }
        if (initial?.type !== "Variable" || !initial.node.init) return;
        if (
          root.scope.variableScope === sourceCode.getScope(node).variableScope &&
          !initializer(node)
        )
          return;
        aliases.set(root, node);
        node = initial.node.init;
      }
      for (const [variable, observedUse] of aliases) {
        const [def] = variable.defs;
        if (
          variable.defs.length !== 1 ||
          def.type !== "Variable" ||
          (def.parent.kind !== "const" && def.parent.kind !== "let") ||
          def.node.id.type !== "Identifier" ||
          parents(def.parent)[0]?.type === "ExportNamedDeclaration" ||
          variable.scope.type === "global" ||
          !variable.scope.isStrict ||
          hasEval(variable.scope)
        )
          return;
        for (const { ref } of changes(variable)) {
          if (ref.identifier === observedUse || unusedCallback(ref) || afterObservation?.(ref))
            continue;
          if (ref.identifier.type !== "Identifier") return;
          const [alias] = parents(ref.identifier);
          if (alias.type !== "VariableDeclarator" || alias.init !== ref.identifier) return;
          const [other] = sourceCode.getDeclaredVariables(alias);
          if (!other) return;
          if (!aliases.has(other)) aliases.set(other, undefined);
        }
      }
      return node;
    }

    function simpleAssignSource(call: CallExpression, captured = false) {
      if (call.arguments.length !== 2 || !intrinsic(call, "assign")) return;
      const source = call.arguments[1];
      const invocationEnd = captured ? assignments().callRange(call)?.end : undefined;
      const afterCopy = (ref: Scope.Reference) =>
        ref.identifier.type === "Identifier" &&
        invocationEnd !== undefined &&
        (ref.from.variableScope.type === "module"
          ? (ref.identifier.range?.[0] ?? 0)
          : (assignments().callRange(ref.identifier)?.start ?? 0)) >= invocationEnd;
      const init = captured ? stableInitializer(source, afterCopy) : initializer(source);
      if (init?.type !== "ObjectExpression" || init.properties.length !== 1) return;
      const [item] = init.properties;
      if (
        item.type !== "Property" ||
        item.kind !== "init" ||
        getStaticPropertyName(item.key, item.computed, sourceCode) !== prop
      )
        return;
      const value = captured ? stableInitializer(item.value, afterCopy) : item.value;
      if (value && literalValue(value) === "local") return source;
    }

    function ownLocalValue(state: PropertyState) {
      return state.kind === "known" && state.own && state.value === "local" ? state : invalid;
    }

    function localCopy(target: PropertyState, call: SimpleCallExpression) {
      if (!call.range || call.optional) return;
      const source = simpleAssignSource(call);
      if (source) return ownLocalValue(spread(target, source, call.range[1], call));
    }

    function firstWrite(
      state: PropertyState,
      variable: Scope.Variable,
      effect: BindingEffect,
      access: Identifier,
    ) {
      const { ref } = effect;
      if (
        state.kind !== "known" ||
        state.own ||
        ref.from !== variable.scope ||
        ref.identifier.type !== "Identifier" ||
        variable.references.find((use) => !use.init) !== ref ||
        hasEval(variable.scope)
      )
        return;
      const origin = initializer(ref.identifier);
      if (!origin || (state.value !== "absent" && state.value.receiver !== unwrap(origin))) return;
      const [member, parent] = parents(ref.identifier);
      const write = member.type === "MemberExpression" ? parent : member;
      const [statement, block] = parents(write);
      const body = blockBody(block);
      if (statement.type !== "ExpressionStatement" || !body) return;
      if (ref.identifier !== access) {
        const next = body[body.indexOf(statement) + 1];
        if (next?.type !== "ExpressionStatement") return;
        const use = unwrap(next.expression);
        const read = use.type === "CallExpression" ? use.callee : use;
        if (read.type !== "MemberExpression" || read.object !== access) return;
      }
      if (write.type === "CallExpression" && write.arguments[0] === ref.identifier)
        return localCopy(state, write);
      if (
        effect.kind === "write" &&
        effect.key === prop &&
        state.value !== "absent" &&
        write.type === "AssignmentExpression" &&
        write.left === member &&
        write.operator === "=" &&
        returnsConstant(write.right) &&
        assignments().resultOfSet(state.value.receiver, prop, write, receiver) === "ordinary"
      )
        return data("local");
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
        statement.type !== "ExpressionStatement" ||
        !blockBody(parents(statement)[0]) ||
        hasEval(variable.scope)
      )
        return invalid;
      return localCopy(target, call) ?? invalid;
    }

    function precedingAssignment(node: Identifier, variable: Scope.Variable): Node | undefined {
      const [def] = variable.defs;
      if (
        def?.type !== "Variable" ||
        def.parent.kind !== "let" ||
        variable.scope !== sourceCode.getScope(node)
      )
        return;
      const [member, call, statement] = parents(node);
      if (
        member.type !== "MemberExpression" ||
        member.object !== node ||
        call.type !== "CallExpression" ||
        call.callee !== member ||
        (!(statement.type === "ExpressionStatement" && statement.expression === call) &&
          !(statement.type === "ReturnStatement" && statement.argument === call))
      )
        return;
      const body = blockBody(parents(statement)[0]);
      if (!body) return;
      const previous = body[body.indexOf(statement) - 1];
      if (previous?.type !== "ExpressionStatement") return;
      const assignment = previous.expression;
      if (
        assignment.type === "AssignmentExpression" &&
        assignment.operator === "=" &&
        assignment.left.type === "Identifier" &&
        binding(assignment.left) === variable
      )
        return assignment.right;
    }

    function variableValue(node: Identifier, until: number): PropertyState {
      const variable = binding(node);
      if (!variable) return untracked;
      const init = initializer(node);
      const scope = sourceCode.getScope(node).variableScope;

      if (variable.scope.variableScope !== scope) {
        const copy = stableInitializer(node);
        if (
          prop !== undefined &&
          copy?.type === "CallExpression" &&
          copy.arguments[0]?.type === "Identifier" &&
          simpleAssignSource(copy, true)
        ) {
          const origin = stableInitializer(
            copy.arguments[0],
            ({ identifier }) =>
              identifier.type === "Identifier" && assignments().runsAfter(identifier, receiver),
          );
          if (
            origin &&
            freshMethod(origin, prop) === "native" &&
            assignments().resultOfSet(origin, prop, copy, receiver) === "ordinary" &&
            !assignments().hasAccessors(origin)
          )
            return data("local");
        }
        if (!init) return untracked;
        if (init.type !== "CallExpression" || !isSingleUseConst(node, variable, sourceCode))
          return invalid;
        const [invocation] = parents(scope.block);
        if (
          ((invocation?.type === "CallExpression" && invocation.callee === scope.block) ||
            (invocation?.type === "Property" && invocation.kind === "get")) &&
          prop &&
          intrinsic(init, "assign") &&
          assignments().canUseSourceType(init, prop, receiver)
        )
          return { kind: "declared", assign: init };
        if (!simpleAssignSource(init)) return invalid;
        const [target] = init.arguments;
        if (target.type !== "Identifier" || !isSingleUseConst(target, binding(target), sourceCode))
          return invalid;
        const origin = initializer(target);
        if (prop === undefined || !origin || freshMethod(origin, prop) !== "native") return invalid;
        return ownLocalValue(read(init, until));
      }
      if (!init) return untracked;
      const assigned = node === receiver ? precedingAssignment(node, variable) : undefined;
      if (assigned && !mayDefineAccessors() && !hasEval(variable.scope))
        return ownLocalValue(read(assigned, until));
      let state = read(init, until);
      let consumed = 0;
      const inReadLoop = (node: Node) =>
        sourceCode.getAncestors(node).some((parent) => loopContains(parent, until));
      const harmless = (effect: BindingEffect) => {
        const { ref } = effect;
        if (
          (ref.from.variableScope === variable.scope.variableScope ||
            (ref.from.variableScope.block.type === "FunctionExpression" &&
              ref.from.variableScope.upper?.variableScope === variable.scope.variableScope &&
              (ref.from.variableScope.block.range?.[0] ?? 0) > until)) &&
          ref.identifier.type === "Identifier" &&
          ref.identifier.range &&
          ref.identifier.range[0] >= until &&
          !inReadLoop(ref.identifier)
        )
          return true;
        if (effect.kind === "escape") {
          if (state.kind !== "declared" || ref.identifier.type !== "Identifier") return false;
          const [parent] = parents(ref.identifier);
          return (
            parent.type === "VariableDeclarator" &&
            parent.id.type === "ObjectPattern" &&
            parent.id.properties.every(
              (p) => p.type === "Property" && p.value.type === "Identifier",
            )
          );
        }
        if (effect.kind === "write")
          return (
            (state.kind === "known" || state.kind === "declared") &&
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
        const replacement = firstWrite(state, variable, effect, node);
        if (replacement) {
          state = replacement;
          continue;
        }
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
        if (start >= until) return invalid;
        if (ref.identifier === node) {
          if (inReadLoop(node)) return invalid;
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
          host.type === "ExpressionStatement" && blockBody(block)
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
      if (target.kind === "invalid") {
        return (incoming.kind !== "invalid" || (assign && simpleAssignSource(assign, true))) &&
          remaining >= 0 &&
          assign &&
          prop &&
          assignments().canUseSourceType(assign, prop, receiver)
          ? { kind: "declared", assign }
          : target;
      }
      if (target.kind === "modified") {
        if (
          assign &&
          prop &&
          assignments().resultOfSet(target.receiver, prop, assign, receiver) === "local"
        )
          return data("local");
        return target;
      }
      if (incoming.kind === "invalid" || incoming.kind === "modified")
        return target.kind === "untracked" && assign ? { kind: "declared", assign } : invalid;
      if (target.kind !== "known" || incoming.kind !== "known") {
        const initial = initializer(source);
        const original = !initial || initial.type === "ObjectExpression" ? source : initial;
        return { kind: "declared", source: original, assign };
      }
      if (target.own?.writable === false) return invalid;
      if (assign && prop && !target.own && target.value !== "absent") {
        const result = assignments().resultOfSet(target.value.receiver, prop, assign, receiver);
        if (result === "native") return { kind: "modified", receiver: target.value.receiver };
        if (result === "uncertain") return { kind: "declared", assign, source };
      }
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
      if (node.type === "MemberExpression") {
        const { object } = node;
        const key = getStaticMemberName(node, sourceCode);
        if (
          !key ||
          object.type !== "Identifier" ||
          !isSingleUseConst(object, binding(object), sourceCode)
        )
          return untracked;
        const holder = initializer(object, true);
        if (holder?.type !== "ObjectExpression" || holder.properties.length !== 1) return untracked;
        const [field] = holder.properties;
        if (
          field.type !== "Property" ||
          field.kind !== "get" ||
          getStaticPropertyName(field.key, field.computed, sourceCode) !== key
        )
          return untracked;
        const value = singleReturn(field.value);
        if (value?.type !== "Identifier") return untracked;
        const state = read(value, until);
        return state.kind === "declared" ? state : untracked;
      }
      if (node.type === "ConditionalExpression") {
        const a = read(node.consequent, until);
        const b = read(node.alternate, until);
        if (a.kind !== "declared" || b.kind !== "declared" || !a.assign || !b.assign)
          return untracked;
        const args = a.assign.arguments;
        const other = b.assign.arguments;
        return args.length === other.length &&
          args.every((arg, i) => initializer(arg, true) === initializer(other[i], true))
          ? a
          : untracked;
      }
      if (node.type !== "CallExpression") return untracked;
      const assign = intrinsic(node, "assign") ? node : undefined;
      if (prop === undefined || node.arguments.some((arg) => arg.type === "SpreadElement"))
        return assign ? { kind: "declared", assign } : untracked;
      const returned = assign ? undefined : localCallReturn(node);
      if (returned?.kind === "identity") {
        const value = read(returned.argument, until);
        return value.kind === "declared" || !mayDefineAccessors() ? value : untracked;
      }
      const sources = assign ? node.arguments.slice(1) : returned?.sources;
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
