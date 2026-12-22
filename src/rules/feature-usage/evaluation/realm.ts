import type { Node } from "estree";
import type ts from "typescript";
import { GLOBAL_OBJECT_NAMES } from "../../../util/ast";
import { isLanguageObject, ownerOf } from "../member-tables";
import type { PlatformTypes } from "../platform-types";
import { interfaceName } from "../program-types";
import { effectOnName, effectOnType, type WriteEffect } from "../write-effects";
import { builtinMethods, builtins as operations } from "./builtins";
import type { Heap } from "./heap";
import { AbstractObject, type Origin, type Realm, type Supplied, type Value } from "./objects";
import { unseen } from "./state";

const noType = () => undefined;

function isTypedArray(name: string): boolean {
  return name !== "Array" && name.endsWith("Array") && isLanguageObject(name);
}

function isAttribute(kind: ReturnType<PlatformTypes["kindOf"]>): boolean {
  return kind === "writable" || kind === "readonly";
}

/** The built-in objects, and everything about an object that only its declared type says. */
export function createRealm(
  types: PlatformTypes,
  tracked: ReadonlySet<string>,
  { adopt, beforeWrite }: Pick<Heap, "adopt" | "beforeWrite">,
  /** The prototype that the class of a type made, if the class is in the file. */
  prototypeOfClass: (type: ts.Type) => AbstractObject | undefined,
) {
  const builtins = new Map<string, AbstractObject>();
  const methods = new Map<string, AbstractObject>();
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
      object = adopt(new AbstractObject({ type: noType, ...origin, builtin: name }, onNewKey));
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
    if (object.prototype) return object.prototype.holds;
    const { builtin: name, type } = object.origin;
    if (name === "Object.prototype") return [null];
    if (isFunction(object)) return [builtin("Function.prototype")];
    if (!type || name === "Function.prototype") return [builtin("Object.prototype")];
    if (name && isTypedArray(name)) return [builtin("TypedArray")];
    const chain = chainsOf(object);
    if (chain.length === 0) return [unseen];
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
    const { builtin: name } = object.origin;
    const owners = [name ?? "", ...(isFunction(object) ? ["Function.prototype"] : [])];
    if (builtinMethods.has(key)) {
      const interfaces = chainsOf(object).flat().map(interfaceName);
      owners.push(...[...interfaces, "Object"].map((owner) => `${owner}.prototype`));
    }
    return owners.map((owner) => `${owner}.${key}`).find((path) => operations.has(path));
  }

  function isFunction({ origin }: AbstractObject): boolean {
    const { invoke, member, builtin: name } = origin;
    return !!invoke || !!member || (name !== undefined && operations.has(name));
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
      if (!descriptor || isAttribute(types.kindOf(type, prop))) continue;
      const name = `${ownerOf(descriptor)}.${prop}`;
      const known = methods.get(name);
      if (known) return known;
      const isLanguage = isLanguageObject(ownerOf(descriptor));
      const created = adopt(
        new AbstractObject({ type: noType, member: { type, prop }, isLanguage }),
      );
      methods.set(name, created);
      return created;
    }
  }

  function effectOn(type: ts.Type | undefined, prop: string): WriteEffect | undefined {
    for (const branch of types.branches(type)) {
      const effect = effectOnType(types, branch, { prop });
      if (effect) return effect;
    }
  }

  function describeMember(
    object: AbstractObject,
    describedBy: AbstractObject,
    key: string,
    at: Node,
  ): AbstractObject {
    const { origin } = describedBy;
    const type = () => types.typeAt(at);
    const home = origin.builtin ? { holder: describedBy, key } : undefined;
    if (describedBy === globalObject)
      return GLOBAL_OBJECT_NAMES.has(key) ? globalObject : builtin(key, { type, home });
    if (key === "prototype" && origin.builtin)
      return nextPrototype(types.instanceOf(origin.type?.()), origin.builtin);
    if (key === "constructor") {
      const [prototype] = prototypesOf(object);
      if (prototype instanceof AbstractObject && prototype.origin.builtin)
        return builtin(prototype.origin.builtin.replace(/\.prototype$/, ""));
    }
    if (key === "toJSON" && chainsOf(describedBy).length) return builtin("toJSON");
    const method = platformMethod(describedBy, key, at);
    if (method && !builtinMethods.has(key)) return method;
    const operation = builtinMember(describedBy, key);
    if (operation) return builtin(operation, { type, member: method?.origin.member });
    if (method) return method;
    // Only the place of the read names the type of a primitive value.
    const chains = chainsOf(describedBy).length
      ? chainsOf(describedBy)
      : receiversAt(at).map((type) => types.prototypeChain(type));
    const names = [origin.builtin ?? "", ...chains.flat().map(interfaceName)];
    const isLanguage = names.some((name) => isLanguageObject(name));
    return adopt(new AbstractObject({ type, home, suppliedBy: origin.type?.(), isLanguage }));
  }

  function supply(source: AbstractObject, prop: string): ReturnType<Realm["supply"]> {
    const { isSnapshot } = source.origin;
    const type = typeOf(source);
    let isInherited = false;
    for (const branch of types.branches(type)) {
      const [descriptor] = types.membersOf(branch, { prop });
      if (descriptor && (isSnapshot || descriptor.ownProperty))
        return supplied({ type: noType, member: { type: branch, prop } }, true);
      isInherited ||= !!descriptor;
    }
    // The loaded library may be too old to declare the member that the prototype has.
    const placement =
      (type && types.placementOf(type, prop)) ?? (isInherited ? "inherited" : undefined);
    if (!placement || placement === "inherited") return placement;
    return supplied({ type: noType, suppliedBy: type }, placement === "own");
  }

  function supplied(origin: Origin, certain: boolean): Supplied {
    return { value: [adopt(new AbstractObject(origin))], certain };
  }

  const supplies = new Map<AbstractObject, Map<string, ReturnType<typeof supply>>>();

  const realm: Realm = {
    tracked,
    beforeWrite,
    prototypesOf,
    noteSetter(object, key) {
      const { type, builtin: name, invoke } = object.origin;
      const isIdentified = !type || name || invoke || object.prototype || chainsOf(object).length;
      if (!isIdentified) ambiguous.add(key);
    },
    isAmbiguous: (key) => ambiguous.has(key),
    isPatched: (key) => patched.has(key),
    classPrototypesOf(object, key) {
      if (!classKeys.has(key) || object.prototype) return;
      const made = branchesOf(object).map((type) => prototypeOfClass(type) ?? unseen);
      return made.some((prototype) => prototype !== unseen) ? made : undefined;
    },
    describe(object, describedBy, key, at) {
      let value = object.described.get(key);
      if (!value) {
        const member = describeMember(object, describedBy, key, at);
        if (object.isVague && !member.origin.member && !member.origin.builtin)
          member.isVague = true;
        value = [member];
        object.described.set(key, value);
      }
      return value;
    },
    effectOfWrite(describedBy, key, value, at) {
      if (!tracked.has(key)) return "replaces";
      // The place of the write names the object too. The rule has asked for its type already.
      const place = types.typeAt(at.type === "MemberExpression" ? at.object : at);
      const effect = effectOn(place, key) ?? effectOn(typeOf(describedBy), key);
      if (!effect) {
        const isTyped = [place, typeOf(describedBy)].some((type) => type && !types.isAny(type));
        // `typeof globalThis` names no interface.
        return isTyped && describedBy !== globalObject ? "replaces" : effectOnName(key);
      }
      if (effect !== "either") return effect;
      // Only an attribute gets a primitive value.
      const isPrimitive = value.every(
        (item) => item !== unseen && !(item instanceof AbstractObject),
      );
      return isPrimitive ? "either" : "replaces";
    },
    supply(source, key) {
      const known = supplies.get(source) ?? new Map<string, ReturnType<typeof supply>>();
      supplies.set(source, known);
      if (!known.has(key)) known.set(key, supply(source, key));
      return known.get(key);
    },
  };

  return { ...realm, globalObject, builtin, classKeys };
}
