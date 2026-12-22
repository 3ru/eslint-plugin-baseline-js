import type { Rule } from "eslint";
import type { CallExpression, NewExpression, ObjectExpression } from "estree";
import type {
  CallMemberWithArgsDescriptor,
  NewWithOptionsDescriptor,
} from "../../../baseline/types";
import {
  getCallObjectArg,
  getCallStringArg,
  getMethodOptions,
  getStaticMemberName,
  objectHasKey,
  objectHasKeyWithValues,
  objectHasKnownDefinedKey,
  objectHasName,
  stripChain,
} from "../../../util/ast";
import type { PlatformReceivers } from "../platform-receivers";
import type { TypedMemberResolver } from "../typed-members";
import { type Match, matchGlobalReference } from "./safe-core";

function matchesObjectArg(
  object: ObjectExpression | null,
  descriptor: NonNullable<CallMemberWithArgsDescriptor["objectArg"]>,
): boolean {
  if (!object) return false;
  for (const key of descriptor.hasKeys ?? []) {
    if (!objectHasKey(object, key)) return false;
  }
  for (const key of descriptor.knownDefinedKeys ?? []) {
    if (!objectHasKnownDefinedKey(object, key)) return false;
  }
  for (const key of descriptor.nameKeys ?? []) {
    if (!objectHasName(object, key)) return false;
  }
  for (const keyValue of descriptor.keyValues ?? []) {
    if (!objectHasKeyWithValues(object, keyValue)) return false;
  }
  return true;
}

export function matchMethodCall(
  context: Rule.RuleContext,
  receivers: PlatformReceivers,
  typedMembers: TypedMemberResolver | undefined,
  node: CallExpression,
  descriptor: CallMemberWithArgsDescriptor,
): Match | undefined {
  const callee = stripChain(node.callee);
  if (callee.type !== "MemberExpression") return;
  let ownedMember = callee;
  if (descriptor.viaCall) {
    const call = stripChain(callee.object);
    if (call.type !== "CallExpression") return;
    const member = stripChain(call.callee);
    if (
      member.type !== "MemberExpression" ||
      getStaticMemberName(member, context.sourceCode) !== descriptor.viaCall.prop
    )
      return;
    ownedMember = member;
  }

  if (descriptor.stringArg) {
    const argument = getCallStringArg(node, descriptor.stringArg.index);
    if (!argument || !descriptor.stringArg.values.includes(argument)) return;
  }
  if (
    descriptor.objectArg &&
    !matchesObjectArg(
      getMethodOptions(node, descriptor.objectArg.index, context.sourceCode),
      descriptor.objectArg,
    )
  )
    return;

  if (
    !receivers.isListedGlobal(ownedMember, descriptor) &&
    !typedMembers?.provesOwner(ownedMember, descriptor.iface)
  )
    return;

  return { node, reference: callee };
}

export function matchConstructorOptions(
  context: Rule.RuleContext,
  node: NewExpression,
  { name, objectArg }: NewWithOptionsDescriptor,
): Match | undefined {
  const match = matchGlobalReference(context, node.callee, name);
  return match && matchesObjectArg(getCallObjectArg(node, objectArg.index), objectArg)
    ? match
    : undefined;
}
