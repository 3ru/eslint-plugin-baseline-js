import type { Node } from "estree";
import type ts from "typescript";
import type { InstanceMemberDescriptor } from "../../baseline/types";
import type { TypedParserServices } from "../../util/typed-parser-services";

export type MemberKey =
  | { kind: "string"; prop: string }
  | { kind: "symbol"; prop: string; escapedName: ts.__String };

/** Whether copying a value of a type gives the target the member. */
export type Supply = "always" | "sometimes" | "never";

/** What declared types say about platform members. Nothing here looks at values. */
export interface PlatformTypes {
  typeAt(node: Node): ts.Type | undefined;
  /** The platform members that one receiver type gives, one entry for each union branch. */
  membersOf(type: ts.Type, key: MemberKey): readonly (readonly InstanceMemberDescriptor[])[];
  /** Whether every branch of the type has the member of `iface` as the standard library declares it. */
  provesOwner(type: ts.Type, key: MemberKey, iface: string): boolean;
  /** Whether a write to the member runs a platform setter instead of adding an own property. */
  isAttribute(type: ts.Type, key: string): boolean;
  /** The library interfaces on the prototype chain, nearest first. */
  prototypeChain(type: ts.Type): readonly string[];
  supplies(source: ts.Type, key: string): Supply;
}

export function createPlatformTypes(_services: TypedParserServices): PlatformTypes {
  throw new Error("not implemented");
}
