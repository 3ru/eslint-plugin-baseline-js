import type { Rule } from "eslint";
import type { CallExpression, FunctionExpression, Node } from "estree";
import { getStaticMemberName, getStaticPropertyName } from "../../util/ast";
import { type createLocalBindings, singleReturn } from "./local-bindings";

type Handlers = Map<string, FunctionExpression>;
type Instance = { handlers: Handlers; attributes: Map<string, Node> };

export function createAttributeReactions(
  context: Rule.RuleContext,
  bindings: ReturnType<typeof createLocalBindings>,
) {
  const { sourceCode } = context;
  const { globalName, globalMayChange, initializer, intrinsic, propertyName } = bindings;
  const registry = new Map<string, Handlers>();
  const elements = new WeakMap<CallExpression, Instance>();

  function register(call: CallExpression) {
    const tag = propertyName(call.arguments[0]);
    const cls = call.arguments[1] && initializer(call.arguments[1], true);
    if (
      !tag ||
      call.arguments.length !== 2 ||
      (cls?.type !== "ClassExpression" && cls?.type !== "ClassDeclaration") ||
      !cls.superClass ||
      globalName(cls.superClass) !== "HTMLElement"
    )
      return;
    let names: Node | null | undefined;
    let callback: FunctionExpression | undefined;
    for (const member of cls.body.body) {
      if (member.type === "StaticBlock") return;
      const key = getStaticPropertyName(member.key, member.computed, sourceCode);
      if (!key || ["constructor", "setAttribute", "hasAttribute"].includes(key)) return;
      if (member.static && key === "observedAttributes") {
        if (member.type === "PropertyDefinition") names = member.value;
        if (member.type === "MethodDefinition" && member.kind === "get")
          names = singleReturn(member.value);
      }
      if (
        !member.static &&
        member.type === "MethodDefinition" &&
        member.kind === "method" &&
        key === "attributeChangedCallback"
      )
        callback = member.value;
    }
    if (names?.type !== "ArrayExpression" || !callback || callback.async || callback.generator)
      return;
    const handlers = new Map<string, FunctionExpression>();
    for (const name of names.elements) {
      if (name?.type !== "Literal" || typeof name.value !== "string") return;
      handlers.set(name.value, callback);
    }
    registry.set(tag, handlers);
  }

  function upgrade(node?: Node) {
    if (
      node?.type !== "CallExpression" ||
      elements.has(node) ||
      node.arguments.length !== 1 ||
      !intrinsic(node, "createElement")
    )
      return;
    const tag = propertyName(node.arguments[0]);
    const handlers = tag && registry.get(tag);
    if (handlers) elements.set(node, { handlers, attributes: new Map() });
  }

  function observe(call: CallExpression, resolve: (node: Node) => Node | undefined) {
    const method = call.callee;
    if (method.type !== "MemberExpression") return;
    const key = getStaticMemberName(method, sourceCode);
    if (
      (key === "define" || key === "upgrade") &&
      globalName(method.object) === "customElements" &&
      !globalMayChange("customElements", key)
    ) {
      if (key === "define") return register(call);
      if (call.arguments[0]) return upgrade(resolve(call.arguments[0]));
    }
    if (!registry.size) return;
    if (key === "createElement") return upgrade(call);
    const target = resolve(method.object);
    if (target?.type !== "CallExpression") return;
    const instance = elements.get(target);
    if (!instance) return;
    const { handlers, attributes } = instance;
    const [attribute, value] = call.arguments;
    const name = propertyName(attribute)?.replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (key !== "setAttribute" || !name || !value || globalMayChange("Element", "setAttribute")) {
      attributes.clear();
      return;
    }
    const previous = attributes.get(name);
    attributes.set(name, value);
    const fn = handlers.get(name);
    if (fn) return { fn, target, args: [attribute, previous, value] };
  }

  function hasAttribute(call: CallExpression, target?: CallExpression) {
    const { callee } = call;
    if (
      !target ||
      callee.type !== "MemberExpression" ||
      callee.object.type !== "ThisExpression" ||
      getStaticMemberName(callee, sourceCode) !== "hasAttribute" ||
      globalMayChange("Element", "hasAttribute")
    )
      return;
    const name = propertyName(call.arguments[0]);
    if (name && elements.get(target)?.attributes.has(name)) return true;
  }

  return { observe, hasAttribute };
}
