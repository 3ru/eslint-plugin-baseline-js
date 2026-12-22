import type ts from "typescript";
import { getIncludedDescriptors } from "../../baseline/loader";
import type { PlatformTypes } from "./platform-types";
import type { MemberKey } from "./program-types";

/** An assignment runs the platform's setter, or it replaces the member. `either` if nothing tells. */
export type WriteEffect = "sets" | "replaces" | "either";

/** The effect on a member of the type, by Web IDL for a Web API and by TypeScript's library for the rest. */
export function effectOnType(
  types: PlatformTypes,
  branch: ts.Type,
  key: MemberKey,
): WriteEffect | undefined {
  const [member] = types.membersOf(branch, key);
  if (member?.setter === true) return "sets";
  if (member && !member.setter && member.compatKey?.startsWith("api.")) return "replaces";
  const kind = types.kindOf(branch, key.prop);
  if (kind) return kind === "writable" ? "sets" : "replaces";
  // A built-in that is newer than the library is a method.
  if (member) return member.setter ? "either" : "replaces";
}

let settableNames: ReadonlySet<string> | undefined;

/** The effect on a member of a platform object that no type describes. */
export function effectOnName(prop: string): WriteEffect {
  settableNames ??= new Set(
    getIncludedDescriptors({ webApis: true, jsBuiltins: true }).flatMap((descriptor) =>
      "setter" in descriptor && descriptor.setter === true ? descriptor.prop : [],
    ),
  );
  return settableNames.has(prop) ? "sets" : "replaces";
}
