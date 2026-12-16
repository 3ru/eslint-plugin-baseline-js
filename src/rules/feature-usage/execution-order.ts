import type { SourceCode } from "eslint";
import type { CallExpression, Node } from "estree";
import { GLOBAL_OBJECT_NAMES, getStaticMemberName } from "../../util/ast";
import { type createLocalBindings, maxProjectionSteps, type NativeMethods } from "./local-bindings";

export function createExecutionOrder(
  sourceCode: SourceCode,
  bindings: ReturnType<typeof createLocalBindings>,
  methods: NativeMethods,
  writes: ReadonlyMap<string, unknown>,
) {
  const { parents, globalName, globalMayChange, hasEval } = bindings;
  const invocations = new Map<Node, { count: number; start?: number; end?: number }>();
  const times = new Map<Node, number>();
  const pauses: number[] = [];

  function visit(node: Node, step: number, topLevel: boolean) {
    times.set(node, times.has(node) ? 0 : step);
    if (topLevel && node.type === "AwaitExpression") pauses.push(step);
  }

  function enter(fn: Node, node: CallExpression) {
    const prior = invocations.get(fn);
    const count = prior?.count ?? 0;
    if (count >= maxProjectionSteps) return false;
    invocations.set(fn, {
      count: count + 1,
      start: prior?.start ?? node.range?.[0],
      end: node.range?.[1],
    });
    return true;
  }

  function position(node: Node) {
    if (times.has(node)) return times.get(node);
    for (const parent of sourceCode.getAncestors(node).reverse()) {
      if ("params" in parent) return;
      if (times.has(parent)) return times.get(parent);
    }
  }

  function callRange(node: Node) {
    const fn = sourceCode.getScope(node).variableScope.block;
    if (
      fn.type !== "FunctionDeclaration" ||
      fn.async ||
      fn.generator ||
      parents(fn)[0]?.type !== "Program"
    )
      return;
    const [variable] = sourceCode.getDeclaredVariables(fn);
    if (variable?.scope.type !== "module" || hasEval(variable.scope)) return;
    const calls = invocations.get(fn);
    if (calls?.count !== variable.references.length) return;
    if (
      variable.references.every((ref) => {
        if (ref.identifier.type !== "Identifier") return false;
        const [call] = parents(ref.identifier);
        return (
          ref.from.variableScope.type === "module" &&
          call.type === "CallExpression" &&
          call.callee === ref.identifier
        );
      })
    )
      return calls;
  }

  function immediateMicrotask(callback: Node) {
    if (
      (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression") ||
      callback.async ||
      callback.generator
    )
      return;
    const [registration] = parents(callback);
    if (
      registration?.type !== "CallExpression" ||
      registration.optional ||
      registration.arguments.length !== 1 ||
      registration.arguments[0] !== callback
    )
      return;
    const { callee } = registration;
    if (
      globalName(callee) === "queueMicrotask" &&
      !globalMayChange("queueMicrotask", "") &&
      ![...GLOBAL_OBJECT_NAMES].some((root) => globalMayChange(root, "queueMicrotask"))
    )
      return registration;
    if (
      callee.type !== "MemberExpression" ||
      callee.optional ||
      getStaticMemberName(callee, sourceCode) !== "then" ||
      !methods.isLibraryMethod(callee, "Promise", "then")
    )
      return;
    const resolution = callee.object;
    if (
      resolution.type === "CallExpression" &&
      !resolution.optional &&
      resolution.arguments.length === 0 &&
      resolution.callee.type === "MemberExpression" &&
      !resolution.callee.optional &&
      globalName(resolution.callee.object) === "Promise" &&
      getStaticMemberName(resolution.callee, sourceCode) === "resolve" &&
      methods.isLibraryMethod(resolution.callee, "PromiseConstructor", "resolve") &&
      !["resolve", "then", "constructor"].some(
        (key) => globalMayChange("Promise", key) || writes.has(key),
      ) &&
      ![...GLOBAL_OBJECT_NAMES].some((root) => globalMayChange(root, "Promise"))
    )
      return registration;
  }

  function task(node: Node) {
    let block = sourceCode.getScope(node).variableScope.block;
    for (let depth = 1; depth <= maxProjectionSteps; depth++) {
      const registration = immediateMicrotask(block);
      if (!registration) return;
      const pos = position(registration);
      if (pos) return { depth, pos };
      block = sourceCode.getScope(registration).variableScope.block;
    }
  }

  function runsAfter(effect: Node, read: Node) {
    const before = task(read);
    if (!before) return false;
    const after = task(effect);
    return (
      !!after &&
      !pauses.some((p) => after.pos < p && p < before.pos) &&
      (after.depth > before.depth || (after.depth === before.depth && after.pos > before.pos))
    );
  }

  return { visit, enter, position, callRange, runsAfter };
}
