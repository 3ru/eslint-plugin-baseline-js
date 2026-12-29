import type { SourceCode } from "eslint";
import type { CallExpression, NewExpression, Node } from "estree";
import type { CallMemberWithArgsDescriptor, NewIdentDescriptor } from "../../../baseline/types";
import { argumentAt, getGlobalPath, getValueSource, unwrap } from "../../../util/ast";
import type { MemberResolver } from "../typed-members";
import type { Match } from "./safe-core";

// https://tc39.es/ecma262/#table-well-known-symbols
const wellKnown = new Set([
  "asyncDispose",
  "asyncIterator",
  "dispose",
  "hasInstance",
  "isConcatSpreadable",
  "iterator",
  "match",
  "matchAll",
  "replace",
  "search",
  "species",
  "split",
  "toPrimitive",
  "toStringTag",
  "unscopables",
]);

/** A symbol type alone could be a Symbol.for() result, which cannot be held weakly. */
function isWeakSymbol(sourceCode: SourceCode, resolver: MemberResolver, node?: Node | null) {
  if (!node) return false;
  const value = getValueSource(node, sourceCode);
  if (value.range && node.range && value.range[0] > node.range[1]) return false;
  const call = value.type === "CallExpression";
  const path = getGlobalPath(call ? value.callee : value, sourceCode);
  if (path?.names[0] !== "Symbol") return false;
  if (call ? path.names.length !== 1 : path.names.length !== 2 || !wellKnown.has(path.names[1]))
    return false;
  // Well-known symbols are fixed properties. Only the global itself can be replaced.
  const reads = call ? path.reads : path.reads.slice(0, -1);
  return !resolver.isReplaced(reads, { checkMethod: true });
}

function weakArgument(
  node: NewExpression | CallExpression,
  index: number,
  resolver: MemberResolver,
) {
  return argumentAt(node, index, resolver.spreadLength, (spread) =>
    resolver.hasProgramMember(spread, spread.argument, "@@iterator"),
  );
}

export function hasWeakSymbol(
  sourceCode: SourceCode,
  resolver: MemberResolver,
  node: NewExpression | CallExpression,
  kind: NonNullable<NewIdentDescriptor["weakSymbol"]>,
): boolean {
  const argument = weakArgument(node, 0, resolver);
  if (!argument) return false;
  if (kind === "target") return isWeakSymbol(sourceCode, resolver, argument);
  const iterable = unwrap(argument);
  if (iterable.type !== "ArrayExpression") return false;
  const map = kind === "entries";
  const found = iterable.elements.some((item) => {
    const entry = item && unwrap(item);
    if (!map) return isWeakSymbol(sourceCode, resolver, entry);
    return (
      entry?.type === "ArrayExpression" && isWeakSymbol(sourceCode, resolver, entry.elements[0])
    );
  });
  return (
    found &&
    !resolver.hasProgramMember(node, node, map ? "set" : "add", map ? "WeakMap" : "WeakSet") &&
    !resolver.hasProgramMember(node, iterable, "@@iterator")
  );
}

export function matchWeakMethod(
  sourceCode: SourceCode,
  resolver: MemberResolver,
  typed: boolean,
  node: CallExpression,
  { iface, prop, weakSymbolArgs }: CallMemberWithArgsDescriptor,
): Match | undefined {
  const member = unwrap(node.callee);
  if (member.type !== "MemberExpression") return;
  if (
    !weakSymbolArgs?.some((index) =>
      isWeakSymbol(sourceCode, resolver, weakArgument(node, index, resolver)),
    )
  )
    return;
  const receiver = getValueSource(member.object, sourceCode);
  if (receiver.range && member.object.range && receiver.range[0] > member.object.range[1]) return;
  if (receiver.type === "NewExpression") {
    const path = getGlobalPath(receiver.callee, sourceCode);
    if (
      path?.names.join(".") !== iface ||
      resolver.isReplaced(path.reads, { checkMethod: true, unbound: true })
    )
      return;
  } else {
    if (
      !typed ||
      receiver.type === "ObjectExpression" ||
      receiver.type === "ArrayExpression" ||
      !resolver.provesOwner(member, iface)
    )
      return;
    // Set and Map are structurally assignable to their weak counterparts.
    if (resolver.nearestInterfaces(receiver).some((name) => name === "Set" || name === "Map"))
      return;
    // TypeScript describes the prototype as an instance. It lacks the required internal slots.
    if (getGlobalPath(receiver, sourceCode)?.names.join(".") === `${iface}.prototype`) return;
  }
  if (resolver.hasProgramMember(member, member.object, prop, iface)) return;
  // Match the ordinary member's range, including for two calls in a chain.
  return { node: member.property, reference: member };
}
