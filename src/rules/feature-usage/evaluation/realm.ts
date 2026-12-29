import type { Node } from "estree";
import type ts from "typescript";
import type { WriteEffect } from "../../../baseline/types";
import { GLOBAL_OBJECT_NAMES } from "../../../util/ast";
import { isLanguageObject, ownerOf } from "../member-tables";
import type { PlatformTypes } from "../platform-types";
import { interfaceName } from "../program-types";
import {
  bindingAt,
  deletableFrom,
  effectOnName,
  effectOnType,
  type PlatformProperty,
  propertyAt,
  receiverInterface,
} from "../write-effects";
import { builtinMethods, builtins as operations } from "./builtins";
import type { Heap } from "./heap";
import type { Identity } from "./identity";
import {
  AbstractObject,
  type Origin,
  type Realm,
  type Supplied,
  type Thing,
  type Value,
} from "./objects";
import { unseen } from "./state";

const noType = () => undefined;

function isTypedArray(name: string): boolean {
  return name !== "Array" && name.endsWith("Array") && isLanguageObject(name);
}

/** The built-in objects, and everything about an object that only its declared type says. */
export function createRealm(
  types: PlatformTypes,
  tracked: ReadonlySet<string>,
  optional: ReadonlySet<string>,
  { adopt }: Pick<Heap, "adopt">,
  identity: Pick<Identity, "pick" | "platformRuns">,
  /** The prototype that the class of a type made, if the class is in the file. */
  prototypeOfClass: (type: ts.Type) => AbstractObject | undefined,
) {
  const builtins = new Map<string, AbstractObject>();
  const methods = new Map<string, AbstractObject>();
  const symbols = new Map<string, AbstractObject>();
  /** Keys that visible code wrote on a built-in prototype, and on the prototype of a class. */
  const patched = new Set<string>();
  const classKeys = new Set<string>();
  /** Keys of setters that may sit on any prototype. */
  const ambiguous = new Set<string>();
  const chains = new Map<AbstractObject, readonly (readonly ts.Type[])[]>();

  function builtin(name: string, origin: Origin = {}): AbstractObject {
    let object = builtins.get(name);
    if (!object) {
      const onNewKey = name.endsWith(".prototype") ? (key: string) => patched.add(key) : undefined;
      object = adopt(
        new AbstractObject({ type: noType, ...origin, builtin: name }, "name", onNewKey),
      );
      builtins.set(name, object);
    }
    return object;
  }

  const globalObject = builtin("globalThis");
  const accessor = {
    get: builtin("get Object.prototype.__proto__"),
    set: builtin("set Object.prototype.__proto__"),
  };
  builtin("Object.prototype").slot("__proto__").holds = [
    { ...accessor, enumerable: false, writable: false, configurable: true },
  ];

  /** The declared type of an object, or the library interface that a cast narrows it to. */
  function typeOf({ origin, assertedType }: AbstractObject): ts.Type | undefined {
    const declared = origin.type?.();
    const asserted = assertedType?.();
    const [narrow] = types.branches(asserted).map((branch) => types.prototypeChain(branch));
    if (!narrow?.length || asserted?.getSymbol() !== narrow[0].getSymbol()) return declared;
    const [wide = []] = types.branches(declared).map((branch) => types.prototypeChain(branch));
    return !wide.length || narrow.includes(wide[0]) ? asserted : declared;
  }

  function branchesOf(object: AbstractObject): readonly ts.Type[] {
    return types.branches(typeOf(object));
  }

  /** For each type that the object may have, the library interfaces on its prototype chain. */
  function chainsOf(object: AbstractObject): readonly (readonly ts.Type[])[] {
    let known = chains.get(object);
    if (!known) {
      known = branchesOf(object)
        .map((branch) => types.prototypeChain(branch))
        .filter((chain) => chain.length);
      chains.set(object, known);
    }
    return known;
  }

  function prototypesOf(object: AbstractObject, key?: string): Value {
    const { builtin: name, iface, invoke, isMethod, type } = object.origin;
    // Reflect owns its operations even if a tracked key such as "set" also occurs on a prototype.
    if (name === "Reflect" && key && operations.has(`Reflect.${key}`)) return [unseen];
    if (object.prototype) return object.prototype.holds;
    if (name === "Object.prototype") return [null];
    if (invoke || isMethod || (name !== undefined && operations.has(name)))
      return [builtin("Function.prototype")];
    if (!type || name === "Function.prototype") return [builtin("Object.prototype")];
    if (name && isTypedArray(name)) return [builtin("TypedArray")];
    const chain = chainsOf(object);
    if (chain.length === 0) {
      const owner = iface ?? (name && receiverInterface(name));
      return [owner ? builtin(`${owner}.prototype`) : unseen];
    }
    if (!name?.endsWith(".prototype")) return chain.map(([next]) => nextPrototype(next));
    return chain.map(([current, next]) => {
      if (name !== "TypedArray.prototype" && inheritsFromTypedArray(current, key))
        return builtin("TypedArray.prototype", { type: () => current });
      const isDeclared = (owner?: ts.Type) => owner && key && types.placementOf(owner, key);
      return isDeclared(current) && !isDeclared(next) ? unseen : nextPrototype(next);
    });
  }

  /**
   * All typed arrays share one parent. The data lists the members of that parent under its name, and
   * TypeScript declares them on each of the arrays.
   */
  function inheritsFromTypedArray(type: ts.Type, prop?: string): boolean {
    if (!isTypedArray(interfaceName(type))) return false;
    const [member] = prop ? types.membersOf(type, { prop }) : [];
    return !member?.compatKey || member.compatKey.includes(".TypedArray.");
  }

  function nextPrototype(type: ts.Type | undefined, name = "Object"): AbstractObject {
    if (!type?.getSymbol()) return builtin(`${name}.prototype`);
    return builtin(`${interfaceName(type)}.prototype`, { type: () => type });
  }

  /** The specified operation that a member runs, looked up by each interface that may own it. */
  function builtinMember(object: AbstractObject, key: string): string | undefined {
    const { builtin: name, iface } = object.origin;
    const owners = [name ?? "", `${iface}.prototype`];
    if (operations.has(`Function.prototype.${key}`) && isFunction(object))
      owners.push("Function.prototype");
    if (builtinMethods.has(key)) {
      const interfaces = chainsOf(object).flat().map(interfaceName);
      if (object.elements.holds.some((list) => list !== unseen)) interfaces.push("Array");
      owners.push(...[...interfaces, "Object"].map((owner) => `${owner}.prototype`));
    }
    return owners.map((owner) => `${owner}.${key}`).find((path) => operations.has(path));
  }

  /** Without types, a value that the platform has under a name may be a function. */
  function isFunction({ origin }: AbstractObject): boolean {
    const { invoke, isMethod, member, builtin: name } = origin;
    if (invoke || isMethod || (name !== undefined && operations.has(name))) return true;
    const type = origin.type?.();
    return type ? types.isCallable(type) : !!member;
  }

  /**
   * The method that every object of an interface shares. An attribute has a value for each object.
   * The receiver's type comes first, because the rule has already asked for it.
   */
  function platformMethod(
    object: AbstractObject,
    prop: string,
    at: Node,
  ): AbstractObject | undefined {
    if (!tracked.has(prop)) return;
    return methodOf(receiversAt(at), prop) ?? methodOf(branchesOf(object), prop);
  }

  function receiversAt(at: Node): readonly ts.Type[] {
    return at.type === "MemberExpression" ? types.branches(types.typeAt(at.object)) : [];
  }

  function methodOf(branches: readonly ts.Type[], prop: string): AbstractObject | undefined {
    for (const type of branches) {
      const [descriptor] = types.membersOf(type, { prop });
      if (!descriptor || types.isAttribute(type, prop)) continue;
      const name = `${ownerOf(descriptor)}.${prop}`;
      const known = methods.get(name);
      if (known) return known;
      const isLanguage = isLanguageObject(ownerOf(descriptor));
      const member = { type, prop };
      const created = adopt(
        new AbstractObject({ type: noType, member, isMethod: true, isLanguage }, "name"),
      );
      methods.set(name, created);
      return created;
    }
  }

  /** `parentElement` can be another element later. An attribute that is never null keeps its object. */
  function mayVary({ knownBy, origin }: AbstractObject, at: Node): boolean {
    return knownBy === "type" && !!origin.member && types.isNullable(types.typeAt(at));
  }

  /** The names that lead to a built-in object from the global object, which itself is `window`. */
  function pathOf(object: AbstractObject): string | undefined {
    return object === globalObject ? "window" : (object.origin.builtin ?? object.origin.path);
  }

  /** The members of the platform under a name, for each type of the object, or else at its path. */
  function propertiesOf(object: AbstractObject, prop: string): readonly PlatformProperty[] {
    const path = pathOf(object);
    const property = path && propertyAt(path, prop);
    if (property) return [property];
    return branchesOf(object).flatMap((type) => types.membersOf(type, { prop }).slice(0, 1));
  }

  /** The most that a write can leave of the platform's member on any of the types. */
  function effectOn(type: ts.Type | undefined, prop: string): WriteEffect | undefined {
    const found = types.branches(type).map((branch) => effectOnType(types, branch, { prop }));
    return (["sets", "keeps", "replaces"] as const).find((effect) => found.includes(effect));
  }

  function describeMember(
    object: AbstractObject,
    describedBy: AbstractObject,
    key: string,
    at: Node,
  ): AbstractObject {
    const { origin } = describedBy;
    const type = () => types.typeAt(at);
    if (origin.builtin === "Symbol") return builtin(`Symbol.${key}`, { type, key: `@@${key}` });
    if (describedBy === globalObject) {
      const member = { prop: key, isGlobal: true };
      const inherited = `EventTarget.prototype.${key}`;
      const name = operations.has(inherited) ? inherited : key;
      return GLOBAL_OBJECT_NAMES.has(key) ? globalObject : builtin(name, { type, member });
    }
    const isPlatform = !!origin.builtin || chainsOf(describedBy).length > 0;
    const member = isPlatform ? { prop: key } : undefined;
    if (key === "prototype") {
      const path = pathOf(describedBy) ?? "";
      // `Temporal.PlainDate` is a class of the platform. `parent.Element` is one of another window.
      if (origin.builtin || isLanguageObject(path.split(".")[0]))
        return nextPrototype(types.instanceOf(origin.type?.()), path);
    }
    if (key === "constructor") {
      const [prototype] = prototypesOf(object);
      if (prototype instanceof AbstractObject && prototype.origin.builtin)
        return builtin(prototype.origin.builtin.replace(/\.prototype$/, ""));
    }
    if (key === "toJSON" && chainsOf(describedBy).length) return builtin("toJSON");
    const method = platformMethod(describedBy, key, at);
    if (method && !builtinMethods.has(key)) return method;
    // A method read on an untyped native instance can be bound and put back.
    if (!method && !member && origin.iface && isLanguageObject(origin.iface) && tracked.has(key)) {
      const prototype = `${origin.iface}.prototype`;
      const property = propertyAt(prototype, key);
      if (property && !property.write)
        return builtin(`${prototype}.${key}`, { type, member: { prop: key } });
    }
    const operation = builtinMember(describedBy, key);
    if (operation) return builtin(operation, { type, member: method?.origin.member ?? member });
    if (method) return method;
    // Only the place of the read names the type of a primitive value.
    const chains = chainsOf(describedBy).length
      ? chainsOf(describedBy)
      : receiversAt(at).map((type) => types.prototypeChain(type));
    const names = [origin.builtin ?? "", ...chains.flat().map(interfaceName)];
    const isLanguage = names.some((name) => isLanguageObject(name));
    const holder = pathOf(describedBy);
    const path = holder && `${holder}.${key}`;
    // The listed method receivers on navigator have [SameObject] in Web IDL.
    if (path && receiverInterface(path)) return builtin(path, { type, member });
    const made = {
      type,
      member,
      path,
      suppliedBy: origin.type?.(),
      suppliedAs: describedBy.assertedType,
      isLanguage,
    };
    const isUnknown = object.knownBy === "nothing" && !member;
    return adopt(new AbstractObject(made, isUnknown ? "nothing" : "type"), at);
  }

  function supply(source: AbstractObject, prop: string): ReturnType<Realm["supply"]> {
    // A Web IDL global operation such as fetch survives an object spread.
    if (source === globalObject && bindingAt("window", prop)?.enumerable) {
      const member = builtin(prop, { member: { prop, isGlobal: true } });
      return { value: [member], certain: true };
    }
    const { isSnapshot } = source.origin;
    const type = typeOf(source);
    if (!type || types.isAny(type)) {
      const { builtin: name } = source.origin;
      // The static members of a Web IDL interface are enumerable, and those of ECMAScript are not.
      if (name && /^[A-Z][^.]*$/.test(name) && !isLanguageObject(name))
        return supplied({ type: noType, member: { prop } }, false);
      const isVisible = !source.origin.type || !!name;
      return isVisible ? undefined : { value: [unseen], certain: false };
    }
    let isInherited = false;
    for (const branch of types.branches(type)) {
      const [descriptor] = types.membersOf(branch, { prop });
      if (descriptor && (isSnapshot || descriptor.ownProperty))
        return supplied({ type: noType, member: { type: branch, prop } }, true);
      isInherited ||= !!descriptor;
    }
    // The loaded library may be too old to declare the member that the prototype has.
    const placement = types.placementOf(type, prop) ?? (isInherited ? "inherited" : undefined);
    if (placement === "inherited") return placement;
    if (!placement) {
      // `Partial<HTMLElement>` can have the members of an element as its own.
      const isNamed = types.branches(type).some((it) => types.namesOf(it, { prop }).length > 0);
      return isNamed ? supplied({ type: noType, member: { prop } }, false) : undefined;
    }
    return supplied({ type: noType, suppliedBy: type }, placement === "own");
  }

  function supplied(origin: Origin, certain: boolean): Supplied {
    return { value: [adopt(new AbstractObject(origin, "type"))], certain };
  }

  /** Whether a value is an object for certain. A type of the program can be wrong about that. */
  function isPresent(thing: Thing): boolean {
    if (!(thing instanceof AbstractObject))
      return thing !== unseen && thing !== null && thing !== undefined;
    if (thing.oneOf) return thing.oneOf.holds.every(isPresent);
    const { builtin: name, invoke, isMethod, type } = thing.origin;
    if (!type || name || invoke || isMethod || thing.prototype) return true;
    if (thing.knownBy === "place") return true;
    const declared = type();
    const isPlatform =
      chainsOf(thing).length > 0 && chainsOf(thing).length === branchesOf(thing).length;
    return isPlatform && !!declared && !types.isNullable(declared);
  }

  const supplies = new Map<AbstractObject, Map<string, ReturnType<typeof supply>>>();

  const realm: Realm = {
    tracked,
    optional,
    prototypesOf,
    keyValue(key) {
      if (!key.startsWith("@@")) return key;
      // Undo the escaping in keysIn before exposing a key to the program.
      if (key.startsWith("@@@")) return key.slice(1);
      return symbols.get(key) ?? builtin(`Symbol.${key.slice(2)}`, { key });
    },
    noteSetter(object, key) {
      const { type, builtin: name, invoke } = object.origin;
      const isIdentified = !type || name || invoke || object.prototype || chainsOf(object).length;
      if (!isIdentified) ambiguous.add(key);
    },
    noteFrozenPrototype() {
      for (const key of tracked) patched.add(key);
    },
    isAmbiguous: (key) => ambiguous.has(key),
    isPatched: (key) => patched.has(key),
    classPrototypesOf(object, key) {
      if (!classKeys.has(key) || object.prototype) return;
      const made = branchesOf(object).map((type) => prototypeOfClass(type) ?? unseen);
      return made.some((prototype) => prototype !== unseen) ? made : undefined;
    },
    describe(object, describedBy, key, at) {
      const known = object.described.get(key);
      if (known && !(known.platformRuns < identity.platformRuns && mayVary(known.member, at)))
        return [known.member];
      const member = describeMember(object, describedBy, key, at);
      if (known) return identity.pick([known.member, member], at);
      object.described.set(key, { member, platformRuns: identity.platformRuns });
      return [member];
    },
    effectOfWrite(describedBy, key, at) {
      // The place of an assignment names the object too.
      const place = at.type === "MemberExpression" ? types.typeAt(at.object) : undefined;
      const declared = typeOf(describedBy);
      const path = pathOf(describedBy);
      const effect =
        effectOn(place, key) ??
        effectOn(declared, key) ??
        (path ? propertyAt(path, key)?.write : undefined);
      if (effect) return { effect, mayLack: optional.has(key) };
      const isTyped = [place, declared].some((type) => type && !types.isAny(type));
      const isMade = describedBy.knownBy === "place";
      const isKnown = path || isTyped || isMade;
      return { effect: isKnown ? "replaces" : effectOnName(key), mayLack: true };
    },
    protectionOf(object, key) {
      const property = propertiesOf(object, key).find(({ fixed }) => fixed);
      if (!property) return;
      return property.kind === "staticMember" && isLanguageObject(property.base)
        ? "constant"
        : "fixed";
    },
    canDelete(object, key) {
      // Of the objects that no path names, only a window has a member that a program can delete.
      const path = pathOf(object);
      const properties = propertiesOf(object, key);
      if (properties.length)
        return properties.every((it) => deletableFrom(it) === (path ?? "window"));
      return path !== undefined && bindingAt(path, key) !== undefined;
    },
    ownDataProperty(object, key) {
      const path = pathOf(object);
      if (!path) return;
      const isGlobal = object === globalObject;
      const name = isGlobal ? key : `${path}.${key}`;
      // Web IDL operations are enumerable, unlike ECMAScript methods. Defining
      // a property on an instance must still shadow any inherited method.
      const property = propertyAt(path, key);
      const method =
        property &&
        !property.write &&
        !property.fixed &&
        (property.kind === "callStatic" ||
          (property.kind === "instanceMember" && path.endsWith(".prototype")));
      const enumerable = method
        ? property.compatKey?.startsWith("api.")
        : bindingAt(path, key)?.enumerable;
      if (enumerable === undefined) return;
      const isLanguage = isLanguageObject(name.split(".")[0]);
      const value =
        object.described.get(key)?.member ??
        builtin(name, { member: { prop: key, isGlobal }, isLanguage });
      return { value, enumerable, writable: true, configurable: true };
    },
    isAttribute: (object, key) =>
      branchesOf(object).some((branch) => types.isAttribute(branch, key)),
    supply(source, key) {
      const known = supplies.get(source) ?? new Map<string, ReturnType<typeof supply>>();
      supplies.set(source, known);
      if (!known.has(key)) known.set(key, supply(source, key));
      return known.get(key);
    },
  };

  return {
    ...{ ...realm, globalObject, builtin, classKeys, symbols, isPresent },
    /** Whether the object is one of the platform, and not data that was read from one. */
    isPlatformObject: (object: AbstractObject) =>
      !object.origin.isSnapshot && (!!object.origin.builtin || chainsOf(object).length > 0),
    /** Whether the platform gives the object a `toJSON` method. */
    hasData: (object: AbstractObject) =>
      !object.origin.isSnapshot &&
      branchesOf(object).some(
        (branch) => types.placementOf(branch, "toJSON") && !types.isAttribute(branch, "toJSON"),
      ),
  };
}
