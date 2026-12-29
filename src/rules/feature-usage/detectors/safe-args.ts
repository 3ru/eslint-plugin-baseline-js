import type { SourceCode } from "eslint";
import type { CallExpression, NewExpression, ObjectExpression } from "estree";
import type {
  CallMemberWithArgsDescriptor,
  NewWithOptionsDescriptor,
  ObjectArg,
} from "../../../baseline/types";
import {
  getCallObjectArg,
  getConstantStringArg,
  getGlobalPath,
  getMethodOptions,
  getStaticMemberName,
  getStaticPropertyName,
  getValueSource,
  objectArrayIncludes,
  objectHasKey,
  objectHasKeyWithValues,
  objectHasKnownDefinedKey,
  objectHasName,
  type SpreadLength,
  unwrap,
} from "../../../util/ast";
import type { PlatformReceivers } from "../platform-receivers";
import type { MemberResolver } from "../typed-members";
import { type Match, matchGlobalReference } from "./safe-core";

// https://mimesniff.spec.whatwg.org/#parse-a-mime-type
// Both parts must be HTTP tokens. Parameters cannot change the essence or cause parse failure.
const MIME_ESSENCE = /^[\t\n\r ]*([\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+)[\t\n\r ]*(?:;|$)/;

/** A spread can replace a representation's data, but it cannot remove its key from the record. */
function hasClipboardType(
  sourceCode: SourceCode,
  record: ObjectExpression,
  type: NonNullable<ObjectArg["clipboardType"]>,
): boolean {
  const records = [record];
  for (const object of records) {
    for (const property of object.properties) {
      if (property.type === "SpreadElement") {
        const spread = unwrap(property.argument);
        if (spread.type === "ObjectExpression") records.push(spread);
        continue;
      }
      const key = getStaticPropertyName(unwrap(property.key), property.computed, sourceCode);
      if (!key) continue;
      const custom = key.startsWith("web ");
      const essence = MIME_ESSENCE.exec(custom ? key.slice(4) : key)?.[1];
      if (essence && (custom ? "web" : essence.toLowerCase()) === type) return true;
    }
  }
  return false;
}

function matchesObjectArg(
  sourceCode: SourceCode,
  object: ObjectExpression | null,
  descriptor: ObjectArg,
): boolean {
  if (!object) return false;
  if (
    descriptor.arrayIncludes &&
    !objectArrayIncludes(object, descriptor.arrayIncludes, sourceCode)
  )
    return false;
  if (descriptor.clipboardType && !hasClipboardType(sourceCode, object, descriptor.clipboardType))
    return false;
  for (const key of descriptor.hasKeys ?? []) {
    if (!objectHasKey(object, key, sourceCode)) return false;
  }
  for (const key of descriptor.knownDefinedKeys ?? []) {
    if (!objectHasKnownDefinedKey(object, key, sourceCode)) return false;
  }
  for (const key of descriptor.nameKeys ?? []) {
    if (!objectHasName(object, key, sourceCode)) return false;
  }
  for (const keyValue of descriptor.keyValues ?? []) {
    if (!objectHasKeyWithValues(object, keyValue, sourceCode)) return false;
  }
  return true;
}

export function matchesCallOptions(
  sourceCode: SourceCode,
  node: CallExpression,
  options: ObjectArg | undefined,
) {
  return (
    !options ||
    matchesObjectArg(sourceCode, getMethodOptions(node, options.index, sourceCode), options)
  );
}

export function matchMethodCall(
  sourceCode: SourceCode,
  receivers: PlatformReceivers,
  typedMembers: MemberResolver | undefined,
  node: CallExpression,
  descriptor: CallMemberWithArgsDescriptor,
): Match | undefined {
  const callee = unwrap(node.callee);
  // A bare function can name a method of the running global scope.
  if (callee.type !== "MemberExpression" && !(callee.type === "Identifier" && descriptor.globals))
    return;
  let ownedMember = callee;
  if (descriptor.viaCall) {
    if (callee.type !== "MemberExpression") return;
    const call = unwrap(callee.object);
    if (call.type !== "CallExpression") return;
    const member = unwrap(call.callee);
    if (
      member.type !== "MemberExpression" ||
      getStaticMemberName(member, sourceCode) !== descriptor.viaCall.prop
    )
      return;
    ownedMember = member;
  }

  if (descriptor.stringArg) {
    const argument = getConstantStringArg(node, descriptor.stringArg.index, sourceCode);
    if (!argument || !descriptor.stringArg.values.includes(argument)) return;
  }
  if (!matchesCallOptions(sourceCode, node, descriptor.objectArg)) return;

  if (!receivers.isListedGlobal(ownedMember, descriptor)) {
    if (
      ownedMember.type !== "MemberExpression" ||
      !typedMembers?.provesOwner(ownedMember, descriptor.iface)
    )
      return;
  }

  if (descriptor.viaMember) {
    if (ownedMember.type !== "MemberExpression") return;
    const source = getValueSource(ownedMember.object, sourceCode);
    const { prop, ifaces } = descriptor.viaMember;
    if (
      source.type !== "MemberExpression" ||
      getStaticMemberName(source, sourceCode) !== prop ||
      !typedMembers?.provesOwner(source, ...ifaces)
    )
      return;
  }

  // A typed global can still have a replacement at an intermediate step such as
  // navigator.serviceWorker. Check the whole path to the method at the time of the call.
  const path = getGlobalPath(ownedMember, sourceCode) ?? undefined;
  return { node, reference: callee, path };
}

export function matchConstructorOptions(
  sourceCode: SourceCode,
  node: NewExpression | CallExpression,
  { name, objectArg }: NewWithOptionsDescriptor,
  spreadLength: SpreadLength,
  callee = node.callee,
): Match | undefined {
  const match = matchGlobalReference(sourceCode, callee, name);
  return match &&
    matchesObjectArg(sourceCode, getCallObjectArg(node, objectArg.index, spreadLength), objectArg)
    ? match
    : undefined;
}
