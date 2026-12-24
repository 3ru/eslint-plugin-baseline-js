import webApiDescriptors from "../../baseline/data/descriptors.api";
import builtInDescriptors from "../../baseline/data/descriptors.jsbi";
import type { TypedDescriptor } from "../../baseline/types";
import { entryOf } from "./memoize";

export type DescriptorsByOwner = ReadonlyMap<string, readonly TypedDescriptor[]>;

interface MemberTables {
  readonly members: ReadonlyMap<string, DescriptorsByOwner>;
  readonly namesByOwner: ReadonlyMap<string, ReadonlySet<string>>;
  readonly languageObjects: ReadonlySet<string>;
}

let tables: MemberTables | undefined;

/** Indexes the data once, when the first file that needs types asks for it. */
function getTables(): MemberTables {
  tables ??= createTables();
  return tables;
}

function createTables(): MemberTables {
  const members = new Map<string, Map<string, TypedDescriptor[]>>();
  const namesByOwner = new Map<string, Set<string>>();
  const languageObjects = new Set(["Function", "JSON", "Object", "Reflect"]);
  for (const descriptor of [...webApiDescriptors, ...builtInDescriptors]) {
    const [area, , name] = descriptor.compatKey?.split(".") ?? [];
    if (area === "javascript" && name) languageObjects.add(name);
    if (descriptor.kind !== "instanceMember" && descriptor.kind !== "member") continue;
    const owner = ownerOf(descriptor);
    entryOf(namesByOwner, owner, () => new Set()).add(descriptor.prop);
    const owners = entryOf(members, descriptor.prop, () => new Map());
    entryOf(owners, owner, (): TypedDescriptor[] => []).push(descriptor);
  }
  return { members, namesByOwner, languageObjects };
}

/** The interface that a key such as `api.Navigator.gpu` names. `api.caches` is in every scope. */
export function ownerOf(descriptor: TypedDescriptor): string {
  if (descriptor.kind === "instanceMember") return descriptor.iface;
  const [, owner, member] = descriptor.compatKey?.split(".") ?? [];
  return member ? owner : "WindowOrWorkerGlobalScope";
}

/** The members with a name, by the interface that has them. */
export function membersNamed(prop: string): DescriptorsByOwner | undefined {
  return getTables().members.get(prop);
}

export function namesOfOwner(owner: string): Iterable<string> {
  return getTables().namesByOwner.get(owner) ?? [];
}

/** Whether ECMAScript defines a built-in object. Everything else on the platform is a Web API. */
export function isLanguageObject(name: string): boolean {
  return getTables().languageObjects.has(name);
}
