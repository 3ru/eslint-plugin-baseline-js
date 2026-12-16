import type { Rule } from "eslint";
import type { CallExpression, Node } from "estree";
import {
  getCallStringArg,
  getLocalProperty,
  getStaticMemberName,
  getStaticPropertyName,
  isSingleUseConst,
} from "../../util/ast";
import { createAttributeReactions } from "./attribute-reactions";
import { createExecutionOrder } from "./execution-order";
import {
  type createLocalBindings,
  maxProjectionSteps,
  type NativeMethods,
  returnsConstant,
  singleReturn,
  unwrap,
} from "./local-bindings";

type Ref = Node | string | { type: "builtin"; owner: string | undefined; key: string };
type Fields = Map<string, Node>;
const descriptorKeys = new Set([
  "constructor",
  "__proto__",
  "get",
  "set",
  "configurable",
  "writable",
  "enumerable",
  "value",
]);
type Invocation = { fn: Node; parent?: Invocation; target?: CallExpression; end: number };
type Accessor = {
  kind: "accessor";
  getter?: Node;
  setter?: Node;
  frame?: Invocation;
  fixed: boolean;
};
type Descriptor = Accessor | { kind: "data"; value?: Node; fixed: boolean } | { kind: "unknown" };
type Write =
  | { kind: "define"; fields?: Fields; frame?: Invocation }
  | { kind: "set"; value: Node }
  | { kind: "delete" };
type Slot<T> = { at: number; value: T }[];

function latest<T>(slot?: Slot<T>, at = Infinity) {
  if (!slot) return;
  let low = 0,
    high = slot.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (slot[mid].at <= at) low = mid + 1;
    else high = mid;
  }
  return slot[low - 1]?.value;
}

function propertyDescriptor(fields?: Fields, prior?: Descriptor, frame?: Invocation): Descriptor {
  if (!fields) return { kind: "unknown" };
  const flag = fields.get("configurable");
  const fixed = flag?.type === "Literal" && flag.value === false;
  if (fields.has("value") || fields.has("writable"))
    return { kind: "data", value: fields.get("value"), fixed };
  const previous = prior?.kind === "accessor" ? prior : undefined;
  if (!previous && !fields.has("get") && !fields.has("set"))
    return { kind: "data", value: prior?.kind === "data" ? prior.value : undefined, fixed };
  return {
    kind: "accessor",
    getter: fields.get("get") ?? previous?.getter,
    setter: fields.get("set") ?? previous?.setter,
    frame: fields.has("get") ? frame : previous?.frame,
    fixed,
  };
}

function propertyValue(desc?: Descriptor) {
  if (desc?.kind === "data") return desc.value;
  if (desc?.kind === "accessor") return singleReturn(desc.getter) ?? undefined;
}

export function createAssignmentEffects(
  context: Rule.RuleContext,
  methods: NativeMethods,
  bindings: ReturnType<typeof createLocalBindings>,
) {
  const { sourceCode } = context;
  const {
    binding,
    initializer,
    parents,
    intrinsic,
    changes,
    globalMayChange,
    hasEval,
    globalName,
    propertyName,
  } = bindings;
  const writes = new Map<string, Map<Ref, Slot<Descriptor | undefined>>>();
  const accessors = new Set<Ref>();
  const assignedKeys = new WeakMap<Fields, string[]>();
  const values = new Map<Node, Slot<Ref>>();
  const literals = new Map<Node, Fields>();
  const order = createExecutionOrder(sourceCode, bindings, methods, writes);
  const { position } = order;
  const uncertain = new Map<string, number>();
  const member = (node: Node) => getStaticMemberName(node, sourceCode);
  let step = 0;

  function maybe(key: string | null) {
    if (key && !uncertain.has(key)) uncertain.set(key, step);
  }

  function remember<K, T>(table: Map<K, Slot<T>>, key: K, value: T) {
    const slot = table.get(key) ?? [];
    slot.push({ at: step, value });
    table.set(key, slot);
  }

  function operation(call: CallExpression) {
    if (intrinsic(call, "defineProperty")) return "defineProperty";
    const callee = initializer(call.callee, true);
    if (callee?.type === "Identifier") {
      const object = bindings.destructuredBase(callee, "defineProperty");
      if (
        object &&
        globalName(object) === "Reflect" &&
        !globalMayChange("Reflect", "defineProperty")
      )
        return "defineProperty";
    }
    if (callee?.type !== "MemberExpression") return;
    const base = globalName(callee.object),
      key = member(callee);
    if (
      (base === "Reflect" || (base === "Object" && key !== "get")) &&
      key &&
      !globalMayChange(base, key)
    )
      return key;
  }

  function owner(ref: Ref) {
    if (typeof ref === "string") return ref;
    if (
      ref.type === "ArrayExpression" ||
      (ref.type === "CallExpression" && intrinsic(ref, "createElement"))
    )
      return methods.prototypeOwner(ref);
    if (ref.type !== "NewExpression" && ref.type !== "CallExpression") return;
    if (ref.type === "CallExpression") {
      const fn = initializer(ref.callee, true);
      if (
        fn?.type === "ArrowFunctionExpression" &&
        !fn.async &&
        fn.body.type === "ObjectExpression" &&
        fields(fn.body)?.has("__proto__") === false
      )
        return "Object";
    }
    const callee = ref.callee.type === "MemberExpression" ? ref.callee.object : ref.callee;
    const name = globalName(initializer(callee, true) ?? callee);
    if (name && methods.prototypeOwner(ref) === name) return name;
  }

  function constructorOf(ref: Ref, at = Infinity): Ref | undefined {
    const name = owner(ref);
    const known = lookup("constructor", ref, name, at);
    const ctor = propertyValue(known);
    if (known && !ctor && known.kind !== "unknown") return;
    return {
      type: "builtin",
      key: "constructor",
      owner: known ? ctor && globalName(initializer(ctor, true) ?? ctor) : name,
    };
  }

  function resolve(input: Node, at = Infinity, depth = 0, frame?: Invocation): Ref {
    const node = unwrap(input);
    if (node.type === "ThisExpression" && frame?.target) return frame.target;
    if (node.type === "Identifier") {
      const variable = binding(node);
      const def = variable?.defs[0];
      for (let call = frame; call; call = call.parent) {
        if (variable?.scope.variableScope.block === call.fn) at = Math.min(call.end, at);
      }
      return (
        (def && latest(values.get(def.name), at)) ??
        (def?.type === "FunctionName" ? def.node : node)
      );
    }
    if (depth >= maxProjectionSteps) return node;
    const next = (n: Node) => resolve(n, at, depth + 1, frame);
    if (
      node.type === "CallExpression" &&
      !node.arguments.length &&
      node.callee.type === "Identifier"
    ) {
      const fn = initializer(node.callee, true);
      if (fn && "params" in fn && !fn.params.length && !fn.async && !fn.generator) {
        const result = singleReturn(fn);
        if (result) return next(result);
      }
    }
    if (node.type === "ConditionalExpression" && node.test.type === "Literal")
      return next(node.test.value ? node.consequent : node.alternate);
    let base: Node, key: string | null;
    if (node.type === "MemberExpression") {
      base = node.object;
      key = member(node);
    } else if (node.type === "CallExpression" && node.arguments[0]) {
      base = node.arguments[0];
      const op = operation(node);
      if (op === "getPrototypeOf") return owner(next(base)) ?? node;
      if (
        node.callee.type === "MemberExpression" &&
        member(node.callee) === "bind" &&
        !globalMayChange("Function", "bind")
      )
        return next(node.callee.object);
      if (op !== "get") return node;
      key = propertyName(node.arguments[1]);
    } else return node;
    if (!key) return node;
    const ref = next(base);
    if (key === "prototype" && typeof ref !== "string") {
      if (ref.type === "builtin") return ref.key === "constructor" ? (ref.owner ?? ref) : ref;
      if (ref.type === "Identifier" && binding(ref)?.defs[0]?.type === "ClassName") return ref;
      if (ref.type === "ObjectExpression") {
        const local = fields(ref)?.get(key);
        if (local) return next(local);
      }
      return globalName(ref) ?? node;
    }
    const name = owner(ref);
    const known = lookup(key, ref, name, at);
    if (key === "constructor") {
      if (
        !known &&
        typeof ref !== "string" &&
        ref.type === "ObjectExpression" &&
        !fields(ref)?.has(key)
      ) {
        const [entry] = ref.properties;
        if (
          ref.properties.length === 1 &&
          entry.type === "Property" &&
          entry.kind === "get" &&
          getStaticPropertyName(entry.key, entry.computed, sourceCode) === key &&
          base.type === "Identifier" &&
          isSingleUseConst(base, binding(base), sourceCode)
        ) {
          const result = singleReturn(entry.value);
          if (result) return next(result);
        }
        return node;
      }
      return constructorOf(ref, at) ?? node;
    }
    const index = Number(key);
    if (
      base.type === "Identifier" &&
      Number.isInteger(index) &&
      index >= 0 &&
      String(index) === key
    ) {
      const id = binding(base);
      if (
        id?.defs[0]?.type === "Variable" &&
        id.defs[0].parent.kind === "const" &&
        id.defs[0].node.init === ref &&
        typeof ref !== "string" &&
        ref.type === "ArrayExpression" &&
        !changes(id).length &&
        !hasEval(id.scope) &&
        !ref.elements.some((e) => e?.type === "SpreadElement")
      ) {
        const item = ref.elements[index];
        if (item) return resolve(item, position(ref) ?? at, depth + 1, frame);
      }
    }
    const cls = initializer(base, true);
    if (cls?.type === "ClassDeclaration" || cls?.type === "ClassExpression") {
      for (const item of cls.body.body)
        if (
          item.type === "MethodDefinition" &&
          item.static &&
          item.kind === "method" &&
          getStaticPropertyName(item.key, item.computed, sourceCode) === key
        )
          return item.value;
    }
    const own =
      propertyValue(known) ??
      (typeof ref !== "string" && ref.type === "ObjectExpression"
        ? fields(ref)?.get(key)
        : undefined);
    if (own && returnsConstant(own)) return own;
    const local = getLocalProperty(base, key, sourceCode);
    if (local) return next(local);
    if (!name || known) return node;
    return { type: "builtin", owner: name, key };
  }

  function copiedKeys(source: Fields) {
    const keys = assignedKeys.get(source);
    if (keys) return keys;
    const tracked = [...source.keys()].filter((k) => descriptorKeys.has(k) || methods.hasMember(k));
    assignedKeys.set(source, tracked);
    return tracked;
  }

  function lookup(key: string, target: Ref, proto?: string, at = Infinity) {
    const targets = writes.get(key);
    return (
      latest(targets?.get(target), at) ?? (proto ? latest(targets?.get(proto), at) : undefined)
    );
  }

  function fields(node?: Node) {
    if (!node) return;
    const ref = resolve(node);
    if (typeof ref === "string" || ref.type !== "ObjectExpression") return;
    const saved = literals.get(ref);
    if (saved) return saved;
    const map: Fields = new Map();
    for (const p of ref.properties) {
      if (p.type !== "Property" || p.kind !== "init") return;
      const key = getStaticPropertyName(p.key, p.computed, sourceCode);
      if (!key) return;
      map.set(key, p.value);
    }
    literals.set(ref, map);
    return map;
  }

  function record(target: Ref, key: string | null, write: Write) {
    if (!key) return;
    if (typeof target !== "string" && target.type !== "builtin" && member(target) === "prototype")
      maybe(key);
    const object =
      typeof target !== "string" && target.type === "ObjectExpression" ? fields(target) : undefined;
    if (object) {
      const next =
        write.kind === "define"
          ? write.fields?.get("value")
          : write.kind === "set"
            ? write.value
            : undefined;
      if (object.has(key) !== !!next) assignedKeys.delete(object);
      if (next) object.set(key, next);
      else object.delete(key);
      return;
    }
    const targets = writes.get(key) ?? new Map<Ref, Slot<Descriptor | undefined>>();
    const own = latest(targets.get(target));
    if (own && own.kind !== "unknown" && own.fixed) return;
    let next: Descriptor | undefined;
    if (write.kind === "define") {
      next = propertyDescriptor(write.fields, own, write.frame);
      if (next.kind !== "data") accessors.add(target);
    } else if (write.kind === "set") {
      const prior = targets.size ? lookup(key, target, owner(target)) : undefined;
      if (prior && prior.kind !== "data") return;
      next = { kind: "data", value: write.value, fixed: false };
    }
    remember(targets, target, next);
    writes.set(key, targets);
  }

  function possible(node: Node) {
    if (node.type === "BlockStatement")
      for (const statement of node.body)
        if (statement.type === "ExpressionStatement") possible(statement);
    const expr = node.type === "ExpressionStatement" ? node.expression : node;
    if (
      expr.type === "AssignmentExpression" &&
      expr.left.type === "MemberExpression" &&
      member(expr.left) === "constructor"
    )
      record(resolve(expr.left.object), "constructor", { kind: "define" });
    if (
      expr.type === "CallExpression" &&
      expr.arguments[0] &&
      member(expr.arguments[0]) === "prototype" &&
      operation(expr) === "defineProperty"
    )
      maybe(getCallStringArg(expr, 1));
  }

  const reactions = createAttributeReactions(context, bindings);

  function condition(test: Node, frame?: Invocation): boolean | undefined {
    if (test.type === "UnaryExpression" && test.operator === "!") {
      const result = condition(test.argument, frame);
      if (result !== undefined) return !result;
    }
    if (test.type === "CallExpression") return reactions.hasAttribute(test, frame?.target);
    if (test.type === "BinaryExpression" && (test.operator === "===" || test.operator === "!==")) {
      const left = resolve(test.left);
      const right = resolve(test.right);
      if (
        typeof left !== "string" &&
        left.type === "Literal" &&
        typeof right !== "string" &&
        right.type === "Literal"
      )
        return (left.value === right.value) === (test.operator === "===");
    }
    const result = resolve(test);
    if (typeof result !== "string" && result.type === "Literal") return !!result.value;
  }

  function scan(node: Node, depth = 0, frame?: Invocation): boolean | "throw" {
    if (depth > maxProjectionSteps) return true;
    step++;
    order.visit(node, step, !frame);
    function read(n: Node) {
      return resolve(n, Infinity, 0, frame);
    }
    function visit(n: Node) {
      return scan(n, depth + 1, frame);
    }
    switch (node.type) {
      case "Program":
      case "BlockStatement":
        for (const statement of node.body) {
          const stop = visit(statement);
          if (stop) return stop;
        }
        break;
      case "ExportNamedDeclaration":
        return !!node.declaration && visit(node.declaration);
      case "ForOfStatement":
        if (!node.await && (node.right.type !== "ArrayExpression" || node.right.elements.length))
          possible(node.body);
        break;
      case "ForInStatement":
      case "ForStatement":
      case "WhileStatement":
      case "DoWhileStatement":
        possible(node.body);
        break;
      case "TryStatement": {
        let stopped = visit(node.block);
        if (stopped === "throw" && node.handler) stopped = visit(node.handler.body);
        return (node.finalizer && visit(node.finalizer)) || stopped;
      }
      case "VariableDeclaration":
        return node.declarations.some(visit);
      case "VariableDeclarator":
        if (node.init && visit(node.init)) return true;
        if (!node.init) break;
        if (node.id.type === "Identifier") remember(values, node.id, read(node.init));
        if (node.id.type === "ObjectPattern" && node.id.properties.length === 1) {
          const [entry] = node.id.properties;
          if (
            entry.type !== "Property" ||
            entry.value.type !== "Identifier" ||
            getStaticPropertyName(entry.key, entry.computed, sourceCode) !== "constructor"
          )
            break;
          const ctor = constructorOf(read(node.init));
          if (ctor) remember(values, entry.value, ctor);
        }
        break;
      case "ExpressionStatement":
        return visit(node.expression);
      case "ReturnStatement":
      case "ThrowStatement":
        if (node.argument) visit(node.argument);
        return node.type === "ThrowStatement" ? "throw" : true;
      case "AwaitExpression":
      case "YieldExpression":
        return !!frame;
      case "IfStatement": {
        const test = condition(node.test, frame);
        if (test === undefined) {
          possible(node.consequent);
          if (node.alternate) possible(node.alternate);
          return !!frame;
        }
        const next = test ? node.consequent : node.alternate;
        return !!next && visit(next);
      }
      case "UnaryExpression":
        if (node.operator === "void") return visit(node.argument);
        if (node.operator === "delete" && node.argument.type === "MemberExpression")
          record(read(node.argument.object), member(node.argument), { kind: "delete" });
        break;
      case "AssignmentExpression": {
        const { left, right } = node;
        if (left.type === "Identifier")
          remember(values, binding(left)?.defs[0]?.name ?? left, read(right));
        if (left.type === "MemberExpression")
          record(read(left.object), member(left), { kind: "set", value: right });
        break;
      }
      case "SequenceExpression":
        return node.expressions.some(visit);
      case "NewExpression":
        return node.arguments.some(visit);
      case "CallExpression": {
        if (frame && node.arguments.some(visit)) return true;
        const reaction = reactions.observe(node, (node) => {
          const ref = read(node);
          if (typeof ref !== "string" && ref.type !== "builtin") return ref;
        });
        const op = operation(node);
        const [first, second, third] = node.arguments;
        const target = first && read(first);
        if (op === "assign")
          for (const source of node.arguments.slice(1)) {
            const props = fields(source);
            if (!props) continue;
            for (const key of copiedKeys(props)) {
              const value = props.get(key);
              if (value) record(target, key, { kind: "set", value });
            }
          }
        if (op === "defineProperties")
          for (const [name, v] of fields(second) ?? [])
            record(target, name, { kind: "define", fields: fields(v), frame });
        if (op === "setPrototypeOf" && first) record(target, "constructor", { kind: "define" });
        if (second && (op === "defineProperty" || op === "set" || op === "deleteProperty")) {
          const key = read(second);
          if (typeof key !== "string" && key.type !== "builtin")
            record(
              target,
              getStaticPropertyName(key, true, sourceCode),
              op === "defineProperty"
                ? { kind: "define", fields: fields(third), frame }
                : op === "set" && third
                  ? { kind: "set", value: third }
                  : { kind: "delete" },
            );
        }
        if (op || node.arguments.some((a) => a.type === "SpreadElement")) break;
        for (const arg of node.arguments)
          if (arg.type === "FunctionExpression" || arg.type === "ArrowFunctionExpression")
            possible(arg.body);
        const fn = reaction?.fn ?? read(node.callee);
        if (
          typeof fn === "string" ||
          !("params" in fn) ||
          !fn.body ||
          fn.generator ||
          !order.enter(fn, node)
        )
          break;
        const args = reaction?.args ?? node.arguments;
        for (const [i, pattern] of fn.params.entries()) {
          const param = pattern.type === "AssignmentPattern" ? pattern.left : pattern;
          const arg = args[i] ?? (pattern.type === "AssignmentPattern" ? pattern.right : undefined);
          if (param.type === "ObjectPattern") {
            const props = fields(arg);
            for (const entry of param.properties) {
              if (entry.type !== "Property") continue;
              const key = getStaticPropertyName(entry.key, entry.computed, sourceCode);
              const value = key && props?.get(key);
              remember(values, entry.value, value ? read(value) : entry.value);
            }
          } else remember(values, param, arg ? read(arg) : param);
        }
        const call = { fn, parent: frame, end: Infinity, target: reaction?.target };
        scan(fn.body, depth + 1, call);
        call.end = step;
      }
    }
    return false;
  }

  function accessor(input?: Node) {
    const fn = input && resolve(input, position(input));
    if (fn && typeof fn !== "string" && fn.type !== "builtin") return fn;
  }

  function storedValue(desc: Accessor, key: string, fixed = false) {
    const setter = accessor(desc.setter);
    let call = singleReturn(setter);
    if (setter && "params" in setter && setter.body?.type === "BlockStatement") {
      const [stmt] = setter.body.body;
      if (setter.body.body.length === 1 && stmt.type === "ExpressionStatement")
        call = stmt.expression;
    }
    if (
      call?.type === "AssignmentExpression" &&
      call.operator === "=" &&
      call.left.type === "Identifier"
    ) {
      const value = singleReturn(accessor(desc.getter));
      const slot = binding(call.left);
      if (slot && value?.type === "Identifier" && slot === binding(value)) return call.right;
    }
    if (fixed) return;
    for (let depth = 0; depth < maxProjectionSteps; depth++) {
      if (call?.type !== "CallExpression" || operation(call) !== "defineProperty") return;
      const data = fields(call.arguments[2]);
      if (!data || call.arguments.length !== 3) return "unknown";
      const value = data.get("value"),
        name = propertyName(call.arguments[1]);
      if (
        name &&
        name !== key &&
        data.size === 1 &&
        value?.type === "CallExpression" &&
        operation(value) === "defineProperty"
      ) {
        call = value;
        continue;
      }
      if (
        [...data.values()].some(
          (x) => x.type !== "Literal" && x.type !== "Identifier" && !returnsConstant(x),
        )
      )
        return "unknown";
      if (name !== key) return;
      return call.arguments[0]?.type === "ThisExpression" ? value : "unknown";
    }
    return "unknown";
  }

  function hasAccessors(target: Node) {
    if (accessors.has(target)) return true;
    const proto = methods.prototypeOwner(target);
    return !!proto && accessors.has(proto);
  }

  function resultOfSet(target: Node, key: string, copy: Node, read: Node) {
    const writeAt = position(copy);
    if ((uncertain.get(key) ?? Infinity) < (writeAt ?? Infinity)) return "uncertain";
    if (!writes.has(key)) return "ordinary";
    if (!writeAt) return hasAccessors(target) ? "uncertain" : "ordinary";
    const proto = methods.prototypeOwner(target);
    const own = latest(writes.get(key)?.get(target), writeAt);
    const before = own ?? lookup(key, target, proto, writeAt);
    if (before?.kind === "unknown") return "uncertain";
    if (before?.kind !== "accessor" || !before.setter) return "ordinary";
    const readAt = position(read);
    if (!readAt) return "uncertain";
    const saved = storedValue(before, key, before === own && before.fixed);
    if (saved === "unknown") return "uncertain";
    const current = lookup(key, target, proto, readAt);
    const after = current?.kind === "accessor" ? current : undefined;
    const expr = saved ?? singleReturn(accessor(after?.getter));
    if (!expr) return "uncertain";
    const value = saved ? resolve(expr, writeAt) : resolve(expr, readAt, 0, after?.frame);
    if (typeof value === "string") return "uncertain";
    if (value.type === "builtin")
      return value.key === key && value.owner && methods.hasPrototype(target, value.owner)
        ? "native"
        : "ordinary";
    if (returnsConstant(value)) return "local";
    if (saved?.type === "Identifier" && binding(saved)?.defs[0]?.type === "Parameter")
      return "ordinary";
    return "uncertain";
  }

  function canUseSourceType(call: CallExpression, key: string, receiver: Node) {
    const target = call.arguments[0] && unwrap(call.arguments[0]);
    if (target?.type !== "Identifier") return false;
    const variable = binding(target),
      origin = initializer(target);
    if (
      !variable ||
      !origin ||
      !bindings.hasOriginalMethod(origin, key) ||
      hasEval(variable.scope) ||
      resultOfSet(origin, key, call, receiver) === "native"
    )
      return false;
    const unresolved = bindings.globalEffects().unresolvedPrototype;
    const changed = (owner: string, prop: string) => {
      const slots = writes.get(prop);
      return (
        globalMayChange(owner, prop) ||
        (!!slots && (slots.has(owner) || slots.has(origin) || unresolved))
      );
    };
    const slots = writes.get(key);
    if (unresolved && slots && !slots.has(origin) && slots.size > Number(slots.has("Object")))
      return false;
    const effects = changes(variable);
    const called = new Set(
      effects.flatMap((effect) => (effect.kind === "call" ? [effect.key] : [])),
    );
    return effects.every((effect) => {
      const { identifier } = effect.ref;
      if (identifier === target) return true;
      if (identifier.type === "Identifier") {
        const [parent, container] = parents(identifier);
        if (
          parent.type === "CallExpression" &&
          container.type === "ConditionalExpression" &&
          container === parents(call)[0] &&
          intrinsic(parent, "assign")
        )
          return true;
      }
      if (
        identifier.type !== "Identifier" ||
        (identifier.range?.[1] ?? Infinity) > (target.range?.[0] ?? 0)
      )
        return false;
      if (effect.kind === "escape") {
        const [parent] = parents(identifier);
        if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier") {
          const [alias] = sourceCode.getDeclaredVariables(parent);
          return (
            !!alias &&
            changes(alias).every(
              (change) =>
                change.kind === "call" &&
                change.key &&
                change.key !== key &&
                methods.prototypeMethod(origin, change.key, changed) !== "modified",
            )
          );
        }
        if (parent.type !== "CallExpression") return false;
        if (intrinsic(parent, "assign")) {
          const keys = fields(parent.arguments[1]);
          return parent.arguments.length === 2 && !!keys && !keys.has(key);
        }
        if (operation(parent) === "defineProperty" && getCallStringArg(parent, 1) === key) {
          const desc = propertyDescriptor(fields(parent.arguments[2]));
          if (desc.kind !== "accessor" || desc.fixed) return false;
          const value = storedValue(desc, key);
          return !!value && value !== "unknown";
        }
        return operation(parent) === undefined;
      }
      if (effect.kind === "write" && effect.key === key) {
        const [parent] = parents(identifier);
        return (
          parent.type === "CallExpression" &&
          operation(parent) === "deleteProperty" &&
          latest(writes.get(key)?.get(origin), position(call))?.kind !== "accessor"
        );
      }
      if (!effect.key || effect.key === key || effect.key === "__proto__") return false;
      if (effect.kind === "call")
        return methods.prototypeMethod(origin, effect.key, changed) !== "modified";
      return !called.has(effect.key);
    });
  }

  scan(sourceCode.ast);
  return {
    resultOfSet,
    hasAccessors,
    canUseSourceType,
    callRange: order.callRange,
    runsAfter: order.runsAfter,
  };
}
