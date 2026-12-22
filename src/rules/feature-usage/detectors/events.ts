import type { CallExpression } from "estree";
import { getIncludedDescriptors } from "../../../baseline/loader";
import type { EventDescriptor } from "../../../baseline/types";
import { stripChain } from "../../../util/ast";
import type { PlatformReceivers } from "../platform-receivers";
import type { DescriptorMatch } from "./safe-core";

const interfacesByType = new Map<string, Set<string>>();
for (const descriptor of getIncludedDescriptors({ webApis: true })) {
  if (descriptor.kind !== "event") continue;
  const interfaces = interfacesByType.get(descriptor.type);
  if (interfaces) interfaces.add(descriptor.iface);
  else interfacesByType.set(descriptor.type, new Set([descriptor.iface]));
}

/** Finds the listener that `addEventListener` registers for a literal event name. */
export function matchEventListener(
  receivers: PlatformReceivers,
  node: CallExpression,
  events: ReadonlyMap<string, readonly EventDescriptor[]>,
): readonly DescriptorMatch[] {
  const [type] = node.arguments;
  if (type?.type !== "Literal" || typeof type.value !== "string") return [];
  const candidates = events.get(type.value);
  const interfaces = interfacesByType.get(type.value);
  if (!candidates || !interfaces) return [];

  const callee = stripChain(node.callee);
  const heardOn = receivers
    .interfacesOf(callee)
    .map((lineage) => lineage.find((name) => interfaces.has(name)));
  return candidates
    .filter(
      (descriptor) =>
        receivers.isListedGlobal(callee, descriptor) ||
        (heardOn.includes(descriptor.iface) && receivers.trustsType(callee, descriptor)),
    )
    .map((descriptor) => ({ node: type, reference: callee, descriptor }));
}
