import type { Node } from "estree";
import type ts from "typescript";
import { maxAlternatives } from "./limits";
import { Cell, type State, union, unseen } from "./state";

type Primitive = string | number | bigint | boolean | null | undefined;

/** One thing that an expression can evaluate to. `unseen` is a value that no visible code made. */
export type Thing = AbstractObject | Primitive | typeof unseen;
export type Value = readonly Thing[];

interface Attributes {
  readonly enumerable: boolean;
  readonly writable: boolean;
  readonly configurable: boolean;
}

export type Property = Attributes &
  ({ readonly value: Thing } | { readonly get: Thing; readonly set: Thing });

/** The fields of a property descriptor that the program gives. */
export type Descriptor = Partial<Attributes & Record<"value" | "get" | "set", Value>>;

/**
 * An own property, or what is known instead.
 * - `skipped`: visible code named the member and left no own property. A source inherits it, a
 *   platform setter took the value, or the code deleted it.
 * - `hidden`: code that is not visible may have written the member. A visible write replaces it.
 * - `unseen`: any code may have changed the member, even into an accessor that takes later writes.
 */
export type Slot = Property | "absent" | "skipped" | "hidden" | typeof unseen;

/** A platform member as a value, so that `bind`, copies and accessors can carry it. */
export interface PlatformMember {
  readonly type: ts.Type;
  readonly prop: string;
}

export interface Arguments {
  readonly values: readonly Value[];
  /** Whether arguments that are not visible may follow the listed ones. */
  readonly open: boolean;
}

/** What the expression that produced an object says about it. */
export interface Origin {
  /** The declared type, which answers for every member that no visible code wrote. */
  readonly type?: () => ts.Type | undefined;
  /** The name that the specification gives to a built-in object, such as `Reflect.get`. */
  readonly builtin?: string;
  readonly member?: PlatformMember;
  /** Where a built-in object has the value from the start. Storing it there again changes nothing. */
  readonly home?: { readonly holder: AbstractObject; readonly key: string };
  /** Whether the function belongs to ECMAScript, whose functions call back before they return. */
  readonly isLanguage?: boolean;
  /** The type that describes the object holding this value, when the value itself is not visible. */
  readonly suppliedBy?: ts.Type;
  /** Whether the object is a serialized copy, which holds the attributes of its type as data. */
  readonly isSnapshot?: boolean;
  /** The `get` trap of a proxy. */
  readonly read?: (key: string, receiver: Value, at: Node) => Value;
  readonly invoke?: (self: Value, args: Arguments, at: Node) => Value;
}

/** An object, named by the place that makes it and the function activation that reaches the place. */
export class AbstractObject {
  readonly exists = new Cell<true>([]);
  readonly properties = new Map<string, Cell<Slot>>();
  /** Every key without a cell of its own. */
  readonly others = new Cell<Slot>(["absent"], this.exists);
  /** Decided by visible code. Until then the origin names the prototype. */
  prototype?: Cell<Thing>;
  /** The elements of an array while every write to it is visible. */
  readonly elements = new Cell<readonly Value[] | typeof unseen>([unseen], this.exists);
  /** Whether only a declared type describes the object, because no visible code gave the value. */
  isTyped = false;
  /** Whether the value comes from code that did not run, so that it may be any object. */
  isVague = false;
  /**
   * Whether a write can leave it as it is. It takes no new members, or it stands for several objects
   * that one place made, of which the write reaches one.
   */
  mayRefuse = false;
  madeAt = 0;
  /** When the elements changed for the last time. */
  filledAt = 0;
  /** A type that the program asserts for an object that no visible code made. */
  assertedType?: () => ts.Type | undefined;
  /** Values that only a declared type describes. Two reads of one key give the same object. */
  readonly described = new Map<string, Value>();

  constructor(
    public origin: Origin,
    private readonly onNewKey?: (key: string) => void,
  ) {}

  slot(key: string): Cell<Slot> {
    let cell = this.properties.get(key);
    if (!cell) {
      cell = new Cell<Slot>(this.others.holds, this.exists);
      this.properties.set(key, cell);
      this.onNewKey?.(key);
    }
    return cell;
  }
}

/**
 * Where a read ends. Past the last visible write, the type of `describedBy` answers. `isChanged`
 * says that a setter may take a later write.
 */
export type Found =
  | { readonly holder: AbstractObject; readonly property: Property }
  | {
      readonly describedBy: AbstractObject;
      readonly isChanged?: true;
      /** A copy or a write named the member and left it in place. */
      readonly isKept?: true;
    }
  | "absent"
  | "skipped";

/** What an object model asks about objects whose contents are not visible. */
export interface Realm {
  /** Keys that a copy accounts for even when the source does not show them. */
  readonly tracked: ReadonlySet<string>;
  /** The next objects on the prototype chain that a read of the key can reach. */
  prototypesOf(object: AbstractObject, key?: string): Value;
  /** The prototypes that classes in the file made, if one has the key and the object is an instance. */
  classPrototypesOf(object: AbstractObject, key: string): Value | undefined;
  /** Records a setter on an object that nothing identifies. It may be any prototype. */
  noteSetter(object: AbstractObject, key: string): void;
  /** Takes note of a write before the model carries it out. */
  beforeWrite(target: Thing): void;
  /** Whether such a setter exists for the key. */
  isAmbiguous(key: string): boolean;
  /** Whether visible code changed the key on a prototype that the platform provides. */
  isPatched(key: string): boolean;
  describe(object: AbstractObject, describedBy: AbstractObject, key: string, at: Node): Value;
  /** Whether a write to the member runs a platform setter or replaces the member. */
  effectOfWrite(
    describedBy: AbstractObject,
    key: string,
    value: Value,
    at: Node,
  ): "sets" | "replaces" | "either";
  /** What a copy takes from a member that only the declared type of its source describes. */
  supply(describedBy: AbstractObject, key: string): Supplied | "inherited" | undefined;
}

export interface Supplied {
  readonly value: Value;
  /** Whether every value of the source type has the member. */
  readonly certain: boolean;
}

type Call = (callee: Thing, self: Value, args: Arguments, at: Node) => Value;

const assigned: Attributes = { enumerable: true, writable: true, configurable: true };

export function argumentsOf(...values: Value[]): Arguments {
  return { values, open: false };
}

/** The internal methods of ordinary objects in ECMAScript, applied to everything a location may hold. */
export function createObjectModel(state: State, realm: Realm, call: Call) {
  const properties = new Map<unknown, Property[]>();

  /** Equal properties are one object, so that a repeated write leaves the state as it was. */
  function intern(property: Property): Property {
    const holder: Thing = "value" in property ? property.value : property.get;
    const setter = "set" in property ? property.set : undefined;
    const known = properties.get(holder) ?? [];
    const isSame = (other: Property) =>
      "value" in other === "value" in property &&
      ("value" in other || other.set === setter) &&
      other.enumerable === property.enumerable &&
      other.writable === property.writable &&
      other.configurable === property.configurable;
    const found = known.find(isSame);
    if (!found) properties.set(holder, [...known, property]);
    return found ?? property;
  }

  /** Applies an action to each alternative from the same state. */
  function each<T>(alternatives: readonly T[], action: (alternative: T) => void): void {
    const paths = alternatives.map((alternative) => () => {
      action(alternative);
      return true;
    });
    const [only] = alternatives;
    const mayRefuse = only instanceof AbstractObject && only.mayRefuse;
    state.branch(mayRefuse ? [() => true, ...paths] : paths);
  }

  /** What an action gives for any of the alternatives. */
  function collect<T>(alternatives: readonly T[], produce: (alternative: T) => Value): Value {
    const values: Value[] = [];
    each(alternatives, (alternative) => {
      values.push(produce(alternative));
    });
    const all = union(values);
    if (all.length <= maxAlternatives) return all;
    state.isLossy = true;
    return [unseen];
  }

  /** `below` holds the objects on the way here. An object made in a loop can be its own prototype. */
  function find(
    object: AbstractObject,
    key: string,
    below: readonly AbstractObject[] = [],
  ): readonly Found[] {
    if (below.includes(object)) return [];
    state.spend(1);
    const slots = (object.properties.get(key) ?? object.others).holds;
    return union(
      slots.map((slot): readonly Found[] => {
        if (slot === "absent") return inherited(object, key, below);
        if (slot === "skipped") {
          const found = inherited(object, key, below);
          if (found.every((end) => end === "absent")) return ["skipped"];
          return found.map((end) =>
            typeof end === "object" && "describedBy" in end ? { ...end, isKept: true } : end,
          );
        }
        if (slot === "hidden") return [{ describedBy: object }];
        if (slot === unseen) return [{ describedBy: object, isChanged: true }];
        return [{ holder: object, property: slot }];
      }),
    );
  }

  function inherited(
    object: AbstractObject,
    key: string,
    below: readonly AbstractObject[] = [],
  ): readonly Found[] {
    const end: Found = object.origin.type ? { describedBy: object } : "absent";
    const made = realm.classPrototypesOf(object, key);
    const isOrdinary = !made && !object.prototype && !realm.isPatched(key);
    if (isOrdinary && !realm.isAmbiguous(key)) return [end];
    const prototypes = made ?? realm.prototypesOf(object, key);
    const found = prototypes.map((prototype): readonly Found[] => {
      if (prototype === unseen) return [{ describedBy: object }];
      if (!(prototype instanceof AbstractObject)) return [end];
      return find(prototype, key, [...below, object]).map((up) => (up === "absent" ? end : up));
    });
    const isShadowed = !object.origin.type || !realm.isAmbiguous(key);
    return union(isShadowed ? found : [...found, [{ describedBy: object, isChanged: true }]]);
  }

  function get(
    target: Thing,
    key: string,
    at: Node,
    onRead?: (found: Found, value: Value) => void,
    receiver: Value = [target],
  ): Value {
    if (target === null || target === undefined) return [];
    if (!(target instanceof AbstractObject))
      return get(new AbstractObject({ type: noType }), key, at, onRead);
    const element = target.origin.read?.(key, receiver, at) ?? elementAt(target, key);
    if (element) {
      onRead?.({ describedBy: target }, element);
      return element;
    }
    const values: Value[] = [];
    each(find(target, key), (found) => {
      let value: Value = [undefined];
      if (typeof found === "object") {
        if ("describedBy" in found) value = realm.describe(target, found.describedBy, key, at);
        else if ("value" in found.property) value = [found.property.value];
        else if (found.property.get !== undefined)
          value = call(found.property.get, receiver, argumentsOf(), at);
      }
      onRead?.(found, value);
      values.push(value);
    });
    return union(values);
  }

  /** Returns whether the write may run a platform setter. Otherwise it runs nothing of the platform. */
  function set(target: Thing, key: string, value: Value, at: Node): boolean {
    realm.beforeWrite(target);
    if (!(target instanceof AbstractObject)) return true;
    let runsPlatform = false;
    each(find(target, key), (found) => {
      if (typeof found === "string") write(target, key, value, assigned);
      else if ("describedBy" in found) {
        const effect = realm.effectOfWrite(found.describedBy, key, value, at);
        if (found.isChanged) state.write(target.slot(key), [unseen]);
        else if (effect === "sets") skip(target, key);
        else write(target, key, value, assigned);
        runsPlatform ||= !found.isChanged && effect !== "replaces";
      } else if ("get" in found.property) {
        if (found.property.set !== undefined)
          call(found.property.set, [target], argumentsOf(value), at);
      } else if (found.property.writable)
        write(target, key, value, found.holder === target ? found.property : assigned);
    });
    return runsPlatform;
  }

  function write(target: AbstractObject, key: string, value: Value, attributes: Attributes): void {
    const { enumerable, writable, configurable } = attributes;
    state.write(
      target.slot(key),
      value.map((item) => intern({ value: item, enumerable, writable, configurable })),
    );
  }

  /**
   * `[[DefineOwnProperty]]`. A field that the descriptor leaves out keeps its current value. When a
   * failure throws, nothing after it runs, so the definition counts as made.
   */
  function define(
    target: Thing,
    key: string,
    descriptor: Descriptor | undefined,
    onFailure: "throw" | "ignore" = "throw",
  ): void {
    realm.beforeWrite(target);
    if (!(target instanceof AbstractObject)) return;
    if (descriptor?.set) realm.noteSetter(target, key);
    const slot = target.slot(key);
    const redefined = slot.holds.map((current): readonly Slot[] => {
      if (!descriptor) return [unseen];
      const known = typeof current === "object" ? current : undefined;
      const isAccessor = "get" in descriptor || "set" in descriptor;
      const isFixed = known && !known.configurable && !(known.writable && !isAccessor);
      if (isFixed && onFailure === "ignore") return [known];
      const attributes = {
        enumerable: descriptor.enumerable ?? known?.enumerable ?? false,
        writable: !isAccessor && (descriptor.writable ?? known?.writable ?? false),
        configurable: descriptor.configurable ?? known?.configurable ?? false,
      };
      const accessor = known && "get" in known ? known : { get: undefined, set: undefined };
      if (
        isAccessor ||
        (known === accessor && !("value" in descriptor || "writable" in descriptor))
      )
        return (descriptor.get ?? [accessor.get]).flatMap((get) =>
          (descriptor.set ?? [accessor.set]).map((set) => intern({ get, set, ...attributes })),
        );
      if (current === unseen && !descriptor.value) return [unseen];
      const kept = known && "value" in known ? known.value : undefined;
      return (descriptor.value ?? [kept]).map((value) => intern({ value, ...attributes }));
    });
    state.write(slot, union(redefined));
  }

  /** Gives every member of an object the same state. */
  function fill(object: AbstractObject, slot: Slot): void {
    for (const cell of [object.others, ...object.properties.values()])
      if (cell.holds.length !== 1 || cell.holds[0] !== slot) state.write(cell, [slot]);
  }

  /** Marks the tracked members of an object as written by code that is not visible. */
  function hide(object: AbstractObject): void {
    if (object.others.holds[0] !== "hidden") state.write(object.others, ["hidden"]);
    for (const [key, cell] of object.properties)
      if (realm.tracked.has(key) && cell.holds[0] !== "hidden") state.write(cell, ["hidden"]);
  }

  /** Keeps the properties of an object as they are. No later write adds or changes one. */
  function freeze(object: AbstractObject): void {
    for (const cell of [object.others, ...object.properties.values()])
      state.write(
        cell,
        cell.holds.map((slot) =>
          typeof slot === "object"
            ? intern({ ...slot, writable: false, configurable: false })
            : unseen,
        ),
      );
  }

  /** Applies a write or a delete of a member whose name is not visible. */
  function changeAny(target: Thing): void {
    realm.beforeWrite(target);
    if (target instanceof AbstractObject) hide(target);
  }

  function remove(target: Thing, key: string): void {
    realm.beforeWrite(target);
    if (!(target instanceof AbstractObject)) return;
    const slot = target.slot(key);
    state.write(
      slot,
      slot.holds.map((held) => (typeof held === "object" && !held.configurable ? held : "skipped")),
    );
  }

  /** Copies own enumerable properties, through setters for `Object.assign` or directly for a spread. */
  function copy(target: AbstractObject, source: Value, through: "set" | "define", at: Node): void {
    function put(key: string, value: Value): void {
      if (through === "set") set(target, key, value, at);
      else write(target, key, value, assigned);
    }
    each(source, (from) => {
      if (!(from instanceof AbstractObject)) return;
      for (const [key, slot] of [...from.properties]) {
        each(slot.holds, (held) => {
          if (typeof held !== "object") return;
          if (held.enumerable) put(key, "value" in held ? [held.value] : get(from, key, at));
          else skip(target, key);
        });
      }
      for (const key of realm.tracked) {
        const { holds } = from.properties.get(key) ?? from.others;
        if (holds.includes(unseen) || holds.includes("hidden"))
          state.write(target.slot(key), ["hidden"]);
        if (!holds.includes("absent")) continue;
        for (const found of inherited(from, key)) {
          if (typeof found === "string") continue;
          const supplied =
            "describedBy" in found ? realm.supply(found.describedBy, key) : "inherited";
          if (supplied === "inherited") skip(target, key);
          else if (supplied)
            each(supplied.certain ? [true] : [true, false], (isPresent) => {
              if (isPresent) put(key, supplied.value);
            });
        }
      }
    });
  }

  function skip(target: AbstractObject, key: string): void {
    const slot = target.slot(key);
    if (slot.holds.includes("absent"))
      state.write(
        slot,
        slot.holds.map((held) => (held === "absent" ? "skipped" : held)),
      );
  }

  return {
    ...{ each, collect, find, get, set, write, define },
    ...{ fill, hide, freeze, remove, changeAny, copy },
  };
}

export type ObjectModel = ReturnType<typeof createObjectModel>;

function noType(): undefined {
  return undefined;
}

function elementAt(array: AbstractObject, key: string): Value | undefined {
  const [elements] = array.elements.holds;
  if (array.elements.holds.length !== 1 || elements === unseen || array.properties.has(key)) return;
  if (key === "length") return [elements.length];
  return /^\d+$/.test(key) ? (elements[Number(key)] ?? [undefined]) : undefined;
}
