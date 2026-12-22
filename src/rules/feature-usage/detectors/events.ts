import type { Rule } from "eslint";
import type { CallExpression, MemberExpression } from "estree";
import { getIncludedDescriptors } from "../../../baseline/loader";
import type { EventDescriptor } from "../../../baseline/types";
import { getGlobalPath, isGlobalNotShadowed, stripChain } from "../../../util/ast";
import type { PlatformReceivers } from "../platform-receivers";
import type { DescriptorMatch, Match } from "./safe-core";

const interfacesByType = new Map<string, Set<string>>();
for (const descriptor of getIncludedDescriptors({ webApis: true })) {
  if (descriptor.kind !== "event") continue;
  const interfaces = interfacesByType.get(descriptor.type);
  if (interfaces) interfaces.add(descriptor.iface);
  else interfacesByType.set(descriptor.type, new Set([descriptor.iface]));
}

/** Finds the listener that `addEventListener` registers for a literal event name. */
export function matchEventListener(
  context: Rule.RuleContext,
  receivers: PlatformReceivers | undefined,
  node: CallExpression,
  events: ReadonlyMap<string, readonly EventDescriptor[]>,
): readonly DescriptorMatch[] {
  const [type] = node.arguments;
  if (type?.type !== "Literal" || typeof type.value !== "string") return [];
  const candidates = events.get(type.value);
  const interfaces = interfacesByType.get(type.value);
  if (!candidates || !interfaces) return [];

  const callee = stripChain(node.callee);
  let path: string | null = null;
  let heardOn: readonly (string | undefined)[] = [];
  if (callee.type === "MemberExpression") {
    path = getGlobalPath(context, callee.object);
    heardOn = (receivers?.interfacesOf(callee) ?? []).map((lineage) =>
      lineage.find((name) => interfaces.has(name)),
    );
    // The DOM library types `self` as a window, but the file can run in a worker.
    if (path === "self") heardOn = heardOn.filter((name) => name !== "Window");
  } else if (callee.type === "Identifier" && isGlobalNotShadowed(context, callee.name, node)) {
    path = "self";
  }
  return candidates
    .filter(
      ({ iface, globals }) => globals?.some((global) => global === path) || heardOn.includes(iface),
    )
    .map((descriptor) => ({ node: type, reference: callee, descriptor }));
}

/**
 * Finds `on<type>` properties of global objects. With types, a handler property is an instance
 * member and has a descriptor of its own.
 */
export function matchEventHandler(
  context: Rule.RuleContext,
  node: MemberExpression,
  { globals }: EventDescriptor,
): Match | undefined {
  const path = getGlobalPath(context, node.object);
  if (globals?.some((global) => global === path)) return { node: node.property, reference: node };
}
