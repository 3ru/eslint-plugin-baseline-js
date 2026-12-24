import type { SourceCode } from "eslint";
import type { CallExpression, Node } from "estree";
import webApiDescriptors from "../../../baseline/data/descriptors.api";
import type { EventDescriptor } from "../../../baseline/types";
import { getStaticPropertyName, getValueSource, unwrap } from "../../../util/ast";
import type { PlatformReceivers } from "../platform-receivers";
import type { OwnEvents } from "./own-events";
import type { OwnMembers } from "./own-members";
import { type DescriptorMatch, receiverOf } from "./safe-core";

const interfacesByType = new Map<string, Set<string>>();
for (const descriptor of webApiDescriptors) {
  if (descriptor.kind !== "event") continue;
  const interfaces = interfacesByType.get(descriptor.type);
  if (interfaces) interfaces.add(descriptor.iface);
  else interfacesByType.set(descriptor.type, new Set([descriptor.iface]));
}

/** Whether a match is a handler property that code of the program can explain. */
export function isOwnHandler(
  { descriptor, reference }: DescriptorMatch,
  ownEvents: OwnEvents,
  { canSupply, isOwnObject }: OwnMembers,
): boolean {
  if (descriptor.kind !== "instanceMember" || !descriptor.prop.startsWith("on")) return false;
  const type = descriptor.prop.slice(2);
  if (!interfacesByType.has(type)) return false;
  const receiver = receiverOf(reference);
  return (
    canSupply(descriptor.prop) || ownEvents.canSend(type) || (!!receiver && isOwnObject(receiver))
  );
}

function isEmpty(node: Node): boolean {
  if (node.type === "Literal") return node.raw === "null";
  return node.type === "Identifier"
    ? node.name === "undefined"
    : node.type === "UnaryExpression" && node.operator === "void";
}

/** Finds the listener that `addEventListener` registers for a fixed event name. */
export function matchEventListener(
  sourceCode: SourceCode,
  receivers: PlatformReceivers,
  ownEvents: OwnEvents,
  { canSupply, isOwnObject }: OwnMembers,
  node: CallExpression,
  events: ReadonlyMap<string, readonly EventDescriptor[]>,
): readonly DescriptorMatch[] {
  const [type, listener] = node.arguments;
  if (!listener || isEmpty(getValueSource(listener, sourceCode))) return [];
  const name = getStaticPropertyName(unwrap(type), true, sourceCode);
  if (name === null) return [];
  const candidates = events.get(name);
  const interfaces = interfacesByType.get(name);
  if (!candidates || !interfaces) return [];
  if (canSupply("addEventListener") || ownEvents.canSend(name)) return [];

  const callee = unwrap(node.callee);
  const receiver = receiverOf(callee);
  if (receiver && (isEmpty(getValueSource(receiver, sourceCode)) || isOwnObject(receiver)))
    return [];
  const isCustom = !!receiver && ownEvents.mayBeCustomElement(receiver);
  const heardOn = (isCustom ? [] : receivers.interfacesOf(callee)).map((lineage) =>
    lineage.find((iface) => interfaces.has(iface)),
  );
  const matches = candidates.filter(
    (descriptor) =>
      receivers.isListedGlobal(callee, descriptor) ||
      (heardOn.includes(descriptor.iface) && receivers.trustsType(callee, descriptor)),
  );
  return matches.map((descriptor) => ({ node: type, reference: callee, descriptor }));
}
