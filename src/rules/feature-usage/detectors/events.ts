import type { Rule, SourceCode } from "eslint";
import type { CallExpression, Identifier, Node } from "estree";
import { getIncludedDescriptors } from "../../../baseline/loader";
import type { EventDescriptor } from "../../../baseline/types";
import { getCalleeName, getCallStringArg, getGlobalReferences, unwrap } from "../../../util/ast";
import { globalNameOf, type PlatformReceivers } from "../platform-receivers";
import type { DescriptorMatch } from "./safe-core";

const interfacesByType = new Map<string, Set<string>>();
for (const descriptor of getIncludedDescriptors({ webApis: true })) {
  if (descriptor.kind !== "event") continue;
  const interfaces = interfacesByType.get(descriptor.type);
  if (interfaces) interfaces.add(descriptor.iface);
  else interfacesByType.set(descriptor.type, new Set([descriptor.iface]));
}

function receiverName(sourceCode: SourceCode, callee: Node): string {
  if (callee.type !== "MemberExpression") return "window";
  const name = globalNameOf(callee.object, sourceCode);
  return name === "self" ? "window" : (name ?? sourceCode.getText(callee.object));
}

const dispatchTargets = new WeakMap<SourceCode, ReadonlyMap<string, ReadonlySet<string>>>();

/** The receivers that the file dispatches its own events on, by event name. */
function getDispatchTargets(sourceCode: SourceCode): ReadonlyMap<string, ReadonlySet<string>> {
  const known = dispatchTargets.get(sourceCode);
  if (known) return known;
  const targets = new Map<string, Set<string>>();
  for (const { identifier } of getGlobalReferences(sourceCode)) {
    if (identifier.name !== "CustomEvent" && identifier.name !== "Event") continue;
    const { parent: creation } = identifier as Identifier & Rule.NodeParentExtension;
    if (creation.type !== "NewExpression") continue;
    const type = getCallStringArg(creation, 0);
    const { parent: dispatch } = creation;
    if (type === null || dispatch.type !== "CallExpression") continue;
    if (getCalleeName(dispatch.callee, sourceCode) !== "dispatchEvent") continue;
    const target = receiverName(sourceCode, unwrap(dispatch.callee));
    const sameType = targets.get(type);
    if (sameType) sameType.add(target);
    else targets.set(type, new Set([target]));
  }
  dispatchTargets.set(sourceCode, targets);
  return targets;
}

// An event that the file dispatches reaches its target, the document and the window.
// https://dom.spec.whatwg.org/#concept-event-dispatch
function hearsOwnEvent(sourceCode: SourceCode, callee: Node, type: string): boolean {
  const targets = getDispatchTargets(sourceCode).get(type);
  if (!targets) return false;
  const listener = receiverName(sourceCode, callee);
  if (listener === "window" || targets.has(listener)) return true;
  return listener === "document" && Array.from(targets).some((target) => target !== "window");
}

/** Finds the listener that `addEventListener` registers for a literal event name. */
export function matchEventListener(
  sourceCode: SourceCode,
  receivers: PlatformReceivers,
  node: CallExpression,
  events: ReadonlyMap<string, readonly EventDescriptor[]>,
): readonly DescriptorMatch[] {
  const [type, listener] = node.arguments;
  if (type?.type !== "Literal" || typeof type.value !== "string" || !listener) return [];
  const candidates = events.get(type.value);
  const interfaces = interfacesByType.get(type.value);
  if (!candidates || !interfaces) return [];

  const callee = unwrap(node.callee);
  const heardOn = receivers
    .interfacesOf(callee)
    .map((lineage) => lineage.find((name) => interfaces.has(name)));
  const matches = candidates.filter(
    (descriptor) =>
      receivers.isListedGlobal(callee, descriptor) ||
      (heardOn.includes(descriptor.iface) && receivers.trustsType(callee, descriptor)),
  );
  if (matches.length === 0 || hearsOwnEvent(sourceCode, callee, type.value)) return [];
  return matches.map((descriptor) => ({ node: type, reference: callee, descriptor }));
}
