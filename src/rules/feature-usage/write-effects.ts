import type ts from "typescript";
import webApiDescriptors from "../../baseline/data/descriptors.api";
import builtInDescriptors from "../../baseline/data/descriptors.jsbi";
import type {
  CallStaticDescriptor,
  StaticMemberDescriptor,
  TypedDescriptor,
  WriteEffect,
} from "../../baseline/types";
import { entryOf, once } from "./memoize";
import type { PlatformTypes } from "./platform-types";
import type { MemberKey } from "./program-types";

/** A member of the platform, with what the specification lets a program do to it. */
export type PlatformProperty = TypedDescriptor | StaticMemberDescriptor | CallStaticDescriptor;

/** The effect on the member that a type has. None if the data lists no such member. */
export function effectOnType(
  types: PlatformTypes,
  branch: ts.Type,
  key: MemberKey,
): WriteEffect | undefined {
  const [member] = types.membersOf(branch, key);
  return member && (member.write ?? "replaces");
}

/** The effect on a member of an object that nothing identifies. It may be of any interface. */
export function effectOnName(prop: string): WriteEffect {
  const found = propertiesNamed(prop).map(({ write }) => write);
  return (["sets", "keeps"] as const).find((effect) => found.includes(effect)) ?? "replaces";
}

/** The member of the object that a path such as `navigator`, `document.body` or `Symbol` names. */
export function propertyAt(path: string, prop: string): PlatformProperty | undefined {
  const prototype = path.endsWith(".prototype");
  return propertiesNamed(prop).find((property) =>
    prototype ? deletableFrom(property) === path : pathsOf(property).includes(path),
  );
}

/** The path of the object from which a program can delete the member. None if the member stays. */
export function deletableFrom(property: PlatformProperty): string | undefined {
  if (property.fixed) return;
  if (property.kind === "staticMember" || property.kind === "callStatic") return property.base;
  // Every other object with own members, such as `location`, keeps them.
  if (property.ownProperty || (property.kind === "member" && property.base === "window"))
    return "window";
  const [owner] = property.compatKey?.split(".").slice(-2) ?? [];
  return `${owner}.prototype`;
}

function propertiesNamed(prop: string): readonly PlatformProperty[] {
  return properties().members.get(prop) ?? [];
}

/** Global functions, constructors and namespaces are configurable own data properties. */
export function bindingAt(path: string, key: string): { readonly enumerable: boolean } | undefined {
  return properties().bindings.get(path)?.get(key);
}

/** The interface of a listed method receiver, even when the parser supplies no types. */
export function receiverInterface(path: string): string | undefined {
  return properties().receivers.get(path);
}

const properties = once(() => {
  const members = new Map<string, PlatformProperty[]>();
  const bindings = new Map<string, Map<string, { enumerable: boolean }>>();
  const receivers = new Map([["navigator", "Navigator"]]);
  function addBinding(name: string, enumerable = false) {
    const dot = name.lastIndexOf(".");
    const owner = dot < 0 ? "window" : name.slice(0, dot);
    entryOf(bindings, owner, () => new Map()).set(name.slice(dot + 1), { enumerable });
  }

  // The standalone rule covers Math.sumPrecise even before the library declares it.
  addBinding("Math.sumPrecise");
  for (const descriptor of [...webApiDescriptors, ...builtInDescriptors])
    switch (descriptor.kind) {
      case "callMemberWithArgs":
      case "awaitedMember":
        for (const path of descriptor.globals ?? []) receivers.set(path, descriptor.iface);
        break;
      case "callGlobal":
        // Web IDL exposes global operations as enumerable properties.
        addBinding(descriptor.name, true);
        break;
      case "newIdent":
      case "newWithOptions":
        addBinding(descriptor.name);
        break;
      case "newMember":
        addBinding(descriptor.base);
        addBinding(`${descriptor.base}.${descriptor.prop}`);
        break;
      case "member":
      case "instanceMember":
      case "staticMember":
      case "callStatic":
        if (descriptor.kind === "staticMember" || descriptor.kind === "callStatic")
          addBinding(descriptor.base);
        entryOf(members, descriptor.prop, () => []).push(descriptor);
    }
  return { members, bindings, receivers };
});

/** The paths of the global objects that have the member. */
function pathsOf(property: PlatformProperty): readonly string[] {
  if (property.kind !== "instanceMember") return [property.base];
  return (property.globals ?? []).map((path) => (path === "self" ? "window" : path));
}
