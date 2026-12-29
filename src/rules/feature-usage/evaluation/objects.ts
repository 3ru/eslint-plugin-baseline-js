import type { Node } from "estree";
import type ts from "typescript";
import type { WriteEffect } from "../../../baseline/types";
import { maxAlternatives, maxElements } from "./limits";
import type { Keys } from "./operation";
import { Cell, Condition, isSameSet, type State, union, unseen } from "./state";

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

/** ToPropertyDescriptor reads each field once, in this order. */
export const descriptorFields: readonly string[] = [
  "enumerable",
  "configurable",
  "value",
  "writable",
  "get",
  "set",
];

/** The fields of a property descriptor that the program gives. */
export type Descriptor = Partial<Attributes & Record<"value" | "get" | "set", Value>>;

/**
 * An own property, or what is known instead.
 * - `skipped`: visible code named the member and left no own property. A source inherits it, a
 *   platform setter took the value, the member is read-only, or the code deleted its own property.
 * - `deleted`: visible code deleted the member that the platform gave to the object itself.
 * - `hidden`: code that is not visible may have written the member. A visible write replaces it.
 * - `unseen`: any code may have changed the member, even into an accessor that takes later writes.
 */
export type Slot = Property | "absent" | "skipped" | "deleted" | "hidden" | typeof unseen;

/** Where the platform has a value. Without a type, the place that reads the value tells whose it is. */
export interface PlatformMember {
  readonly type?: ts.Type;
  readonly prop: string;
  readonly isGlobal?: boolean;
}

/** Which own keys an operation visits. */
export type KeySelection = "enumerableStrings" | "enumerable" | "strings" | "symbols" | "all";

/** The elements of an array, the values of a set, or the entries of a map. */
export interface List {
  readonly items: readonly Value[];
  /** Whether the list has these items in this order. If not, the only item is all that it may have. */
  readonly isExact: boolean;
}

export interface Arguments {
  readonly values: readonly Value[];
  /** Whether arguments that are not visible may follow the listed ones. */
  readonly open: boolean;
  /** What each of them may be, if a visible list gives them. */
  readonly rest?: Value;
}

/** What the expression that produced an object says about it. */
export interface Origin {
  /** The declared type, which answers for every member that no visible code wrote. */
  readonly type?: () => ts.Type | undefined;
  /** The interface of an object that a literal or a constructor makes, such as `Map`. */
  readonly iface?: string;
  /** The name of the members that a symbol is the key of. */
  readonly key?: string;
  /** The name that the specification gives to a built-in object, such as `Reflect.get`. */
  readonly builtin?: string;
  /** The names that lead from the global object to what an attribute gives, such as `document.body`. */
  readonly path?: string;
  /** The member that the platform has the value under. No store, copy or `bind` changes it. */
  readonly member?: PlatformMember;
  /** Binding only the receiver leaves the argument positions intact. */
  readonly binding?: { readonly target?: string; readonly prepends: boolean };
  /** Whether the value is a method of the platform. */
  readonly isMethod?: boolean;
  /** Whether the function belongs to ECMAScript, whose functions call back before they return. */
  readonly isLanguage?: boolean;
  /** The type that describes the object holding this value, when the value itself is not visible. */
  readonly suppliedBy?: ts.Type;
  /** The type asserted for an object before a member was read from it. */
  readonly suppliedAs?: () => ts.Type | undefined;
  /** Whether the object is a serialized copy, which holds the attributes of its type as data. */
  readonly isSnapshot?: boolean;
  /** What a parser reads from a text that visible code made. */
  readonly data?: Value;
  /** What an exotic object gives for a key, instead of a property. */
  readonly read?: (key: string, receiver: Value, at: Node) => Value | undefined;
  /** What a proxy forwards an own descriptor lookup and definition to, if it traps neither. */
  readonly definitionTarget?: Value;
  /** A proxy can intercept a set before an own descriptor lookup, even on the prototype chain. */
  readonly mayTrapSet?: boolean;
  /** Runs a trap of a proxy. Returns nothing if the proxy has no such trap. */
  readonly trap?: (name: string, args: readonly Value[], at: Node) => Value | undefined;
  readonly invoke?: (self: Value, args: Arguments, at: Node) => Value;
  /** What `new` does with a proxy that has a trap for it. */
  readonly construct?: (args: Arguments, at: Node) => Value;
}

/** The lists that a collection may have. */
export class Elements extends Cell<List | typeof unseen> {
  private readonly known: List[] = [];

  constructor(owner: Cell<true>) {
    super([unseen], owner);
  }

  /** Equal lists are one object, so that a repeated write leaves the state as it was. */
  listOf(items: readonly Value[], isExact: boolean): List {
    const isEqual = (list: List) =>
      list.isExact === isExact &&
      list.items.length === items.length &&
      list.items.every((value, index) => isSameSet(value, items[index]));
    const known = this.known.find(isEqual);
    if (known) return known;
    const list = { items, isExact };
    this.known.push(list);
    return list;
  }

  override summaryOf(lists: readonly (List | typeof unseen)[]): List | undefined {
    const items = lists.flatMap((list) => (list === unseen ? [] : list.items));
    return lists.includes(unseen) ? undefined : this.listOf([summarize(items)], false);
  }
}

interface Described {
  readonly member: AbstractObject;
  /** How often code of the platform had run by then. */
  readonly platformRuns: number;
}

/**
 * What tells which object it is. The place that makes an object tells it from every other one. The
 * platform gives its own objects by name. One that only a declared type describes can be any object
 * that went out of view, and the value of code that did not run can be any object at all.
 */
export type KnownBy = "place" | "name" | "type" | "nothing";

/** An object, named by the place that makes it and the function activation that reaches the place. */
export class AbstractObject {
  /** The place that made the object, or that got it from code that is not visible. */
  place?: Node;
  /** Tells whether code that does not run here may write a member at any time. */
  isOpen: (key?: string) => boolean = () => false;
  readonly exists = new Cell<true>([], undefined, { isPrivate: true });
  readonly properties = new Map<string, Cell<Slot>>();
  /** Every key without a cell of its own. */
  readonly others = new Cell<Slot>(["absent"], this.exists);
  /** Decided by visible code. Until then the origin names the prototype. */
  prototype?: Cell<Thing>;
  /** What visible code put into a collection. */
  readonly elements = new Elements(this.exists);
  /** Whether it stands for several objects, of which a write reaches one. */
  isSeveral = false;
  /**
   * What a reference to one of several objects can be. A member that was not written through the
   * reference is the one that the object has.
   */
  oneOf?: Cell<Thing>;
  /** The references that may be this object. */
  readonly references = new Set<AbstractObject>();
  /** Whether a write can leave it as it is, because it takes no new members. */
  mayRefuse = false;
  /** Whether this object was frozen on each path that reaches a write. */
  frozen?: Condition;
  /** A type that the program asserts for an object that no visible code made. */
  assertedType?: () => ts.Type | undefined;
  /** The members that only a declared type describes, by key, and when a read found them first. */
  readonly described = new Map<string, Described>();

  constructor(
    public origin: Origin,
    readonly knownBy: KnownBy,
    private readonly onNewKey?: (key: string) => void,
  ) {}

  slot(key: string): Cell<Slot> {
    let cell = this.properties.get(key);
    if (!cell) {
      const isOpen = this.isOpen(key);
      const { holds } = this.others;
      cell = new Cell<Slot>(isOpen ? union([holds, [unseen]]) : holds, this.exists, { isOpen });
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
  /** The names of the members that a browser of the target may lack. */
  readonly optional: ReadonlySet<string>;
  /** The original string or symbol that an enumeration or a proxy trap receives. */
  keyValue(key: string): string | AbstractObject;
  /** The next objects on the prototype chain that a read of the key can reach. */
  prototypesOf(object: AbstractObject, key?: string): Value;
  /** The prototypes that classes in the file made, if one has the key and the object is an instance. */
  classPrototypesOf(object: AbstractObject, key: string): Value | undefined;
  /** Records a setter on an object that nothing identifies. It may be any prototype. */
  noteSetter(object: AbstractObject, key: string): void;
  /** A freeze can make even a member with no visible write non-writable. */
  noteFrozenPrototype(): void;
  /** Whether such a setter exists for the key. */
  isAmbiguous(key: string): boolean;
  /** Whether visible code changed the key on a prototype that the platform provides. */
  isPatched(key: string): boolean;
  describe(object: AbstractObject, describedBy: AbstractObject, key: string, at: Node): Value;
  effectOfWrite(describedBy: AbstractObject, key: string, at: Node): MemberWrite;
  /** A fixed member can be a non-enumerable ECMAScript constant or another protected property. */
  protectionOf(object: AbstractObject, key: string): "constant" | "fixed" | undefined;
  /** Whether the object itself has a member of the platform that a program can delete. */
  canDelete(object: AbstractObject, key: string): boolean;
  /** The initial descriptor of an own data property that the platform provides. */
  ownDataProperty(object: AbstractObject, key: string): Property | undefined;
  /** Whether the declared type gives the member as an attribute and not as a method. */
  isAttribute(describedBy: AbstractObject, key: string): boolean;
  /** What a copy takes from a member that only the declared type of its source describes. */
  supply(describedBy: AbstractObject, key: string): Supplied | "inherited" | undefined;
}

/** What an object model asks about the objects that a value can be. */
export interface Identities {
  /** The other objects that can be the same one as a value and have what a write changes. */
  mayBe(target: Thing, has: (object: AbstractObject) => boolean): readonly AbstractObject[];
  /** A reference to one of the objects that a place may give. */
  pick(value: Value, at: Node): Value;
  /** Notes that a value went where no visible code can follow it. */
  lose(value: Value): void;
  isLost(thing: Thing): boolean;
}

/** What an assignment does to a member that no visible code wrote. */
export interface MemberWrite {
  readonly effect: WriteEffect;
  /** Whether the object may lack the member, so that the assignment gives it one of its own. */
  readonly mayLack: boolean;
}

export interface Supplied {
  readonly value: Value;
  /** Whether every value of the source type has the member. */
  readonly certain: boolean;
}

type Call = (callee: Thing, self: Value, args: Arguments, at: Node) => Value;

/** The attributes of a property that an assignment or a literal makes. */
export const plain: Attributes = { enumerable: true, writable: true, configurable: true };

export function argumentsOf(...values: Value[]): Arguments {
  return { values, open: false };
}

/** Everything that some values may be, as one value. Too many constants count as an unknown one. */
export function summarize(values: readonly Value[]): Value {
  const objects = new Set<Thing>();
  const constants = new Set<Thing>();
  for (const value of values)
    for (const thing of value) (thing instanceof AbstractObject ? objects : constants).add(thing);
  if (objects.size >= maxAlternatives) return [unseen];
  const isKnown = objects.size + constants.size <= maxAlternatives;
  return isKnown ? [...objects, ...constants] : [...objects, unseen];
}

/** The internal methods of ordinary objects in ECMAScript, applied to everything a location may hold. */
export function createObjectModel(state: State, realm: Realm, identities: Identities, call: Call) {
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
    if (!alternatives.length) return;
    const paths = alternatives.map((alternative) => () => {
      action(alternative);
      return true;
    });
    const [only] = alternatives;
    const mayStay = only instanceof AbstractObject && (only.mayRefuse || only.isSeveral);
    if (!state.branch(mayStay ? [() => true, ...paths] : paths)) state.depart();
  }

  /** What an action gives for any of the alternatives. */
  function collect<T>(alternatives: readonly T[], produce: (alternative: T) => Value): Value {
    const values: Value[] = [];
    each(alternatives, (alternative) => {
      values.push(produce(alternative));
    });
    const all = union(values);
    if (all.length <= maxAlternatives) return all;
    identities.lose(all);
    return [unseen];
  }

  /** `below` holds the objects on the way here. An object made in a loop can be its own prototype. */
  function find(
    object: AbstractObject,
    key: string,
    below: readonly AbstractObject[] = [],
    forSet = false,
  ): readonly Found[] {
    if (below.includes(object)) return [];
    state.spend(1);
    if (forSet && object.origin.mayTrapSet) return [{ describedBy: object }];
    const slots = slotOf(object, key).holds;
    return union(
      slots.map((slot): readonly Found[] => {
        if (slot === "absent") return inherited(object, key, below, forSet);
        if (slot === "skipped") {
          const found = inherited(object, key, below, forSet);
          if (found.every((end) => end === "absent")) return ["skipped"];
          return found.map((end) =>
            typeof end === "object" && "describedBy" in end ? { ...end, isKept: true } : end,
          );
        }
        if (slot === "deleted") return ["skipped"];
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
    forSet = false,
  ): readonly Found[] {
    if (object.oneOf)
      return union(
        object.oneOf.holds.map((one) =>
          one instanceof AbstractObject ? find(one, key, [...below, object], forSet) : [],
        ),
      );
    // Object.prototype supplies no descriptor fields except those written by the program.
    const omitted = object.origin.builtin === "Object.prototype" && descriptorFields.includes(key);
    const end: Found = object.origin.type && !omitted ? { describedBy: object } : "absent";
    const made = realm.classPrototypesOf(object, key);
    const isOrdinary = !made && !object.prototype && !realm.isPatched(key);
    if (isOrdinary && !realm.isAmbiguous(key)) return [end];
    const prototypes = made ?? realm.prototypesOf(object, key);
    const found = prototypes.map((prototype): readonly Found[] => {
      if (prototype === unseen) return [{ describedBy: object }];
      if (!(prototype instanceof AbstractObject)) return [end];
      return find(prototype, key, [...below, object], forSet).map((up) =>
        up === "absent" ? end : up,
      );
    });
    // An object known only by type can intercept a write before it reaches the prototype.
    const mayIntercept = forSet && (object.knownBy === "type" || object.knownBy === "nothing");
    const isShadowed = !mayIntercept && (!object.origin.type || !realm.isAmbiguous(key));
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
    if (typeof target === "string" && isElementKey(key))
      return [key === "length" ? target.length : target[Number(key)]];
    if (!(target instanceof AbstractObject)) {
      const iface = typeof target === "string" ? "String" : undefined;
      return get(new AbstractObject({ type: noType, iface }, "type"), key, at, onRead, receiver);
    }
    const element = target.origin.read?.(key, receiver, at) ?? readElement(target, key, at);
    if (element) {
      onRead?.({ describedBy: target }, element);
      return element;
    }
    const values: Value[] = [];
    each(find(target, key), (found) => {
      let value: Value = [undefined];
      if (typeof found === "object") {
        if ("describedBy" in found) {
          const holder = target.oneOf ? found.describedBy : target;
          value = realm.describe(holder, found.describedBy, key, at);
        } else if ("value" in found.property) value = [found.property.value];
        else if (found.property.get !== undefined)
          value = call(found.property.get, receiver, argumentsOf(), at);
      }
      onRead?.(found, value);
      values.push(value);
    });
    return union(values);
  }

  /**
   * Changes an object, and may change every other one that can be the same object and has what the
   * action changes.
   */
  function change(
    target: Thing,
    action: (object: AbstractObject) => void,
    has: (object: AbstractObject) => boolean,
  ): void {
    const others = identities.mayBe(target, has);
    if (target instanceof AbstractObject) action(target);
    for (const other of others)
      state.branch([
        () => true,
        () => {
          action(other);
          return true;
        },
      ]);
  }

  /** A conditional freeze can go with a replacement that only the frozen object has. */
  function changeProperty(
    target: Thing,
    key: string,
    action: (object: AbstractObject) => void,
  ): void {
    const apply = (object: AbstractObject) => {
      const { frozen } = object;
      if (!frozen || frozen.holds.length === 1) return action(object);
      each(frozen.holds, (isFrozen) => {
        state.assume(frozen, isFrozen);
        action(object);
      });
    };
    change(target, apply, hasOwn(key));
  }

  /** Returns whether the write may run a platform setter. Otherwise it runs nothing of the platform. */
  function set(
    target: Thing,
    key: string,
    value: Value,
    at: Node,
    onFailure: "throw" | "ignore" = "ignore",
    receiver?: Value,
  ): boolean {
    let runsPlatform = !(target instanceof AbstractObject);
    if (receiver && (receiver.length !== 1 || receiver[0] !== target)) {
      if (target instanceof AbstractObject) setWithReceiver(target, key, value, at, receiver);
      return false;
    }
    if (trapOf(target)?.("set", [[realm.keyValue(key)], value, [target]], at)) return false;
    changeProperty(target, key, (object) => {
      const isSetter = setOn(object, key, value, at, onFailure);
      if (object === target) runsPlatform ||= isSetter;
    });
    return runsPlatform;
  }

  /** Reflect.set looks up the descriptor on the target but writes to its receiver. */
  function setWithReceiver(
    target: AbstractObject,
    key: string,
    value: Value,
    at: Node,
    receiver: Value,
  ): void {
    const put = (object: Thing) => {
      if (object instanceof AbstractObject && !object.origin.trap)
        changeProperty(object, key, (own) => writeReceiver(own, key, value));
    };
    const store = () =>
      each(receiver, (object) => {
        const forwarded = object instanceof AbstractObject && object.origin.definitionTarget;
        if (forwarded) each(forwarded, put);
        else put(object);
      });
    each(find(target, key, [], true), (found) => {
      if (typeof found === "string") return store();
      if ("describedBy" in found) {
        const holder = found.describedBy;
        if (holder.origin.mayTrapSet) {
          holder.origin.trap?.("set", [[realm.keyValue(key)], value, receiver], at);
          return;
        }
        if (realm.effectOfWrite(holder, key, at).effect !== "replaces") return;
        if (holder.frozen?.holds.includes(true) && realm.canDelete(holder, key)) return;
        // The prototype can inherit a writable method without owning it.
        const known =
          holder.knownBy === "place" ||
          holder.origin.builtin?.endsWith(".prototype") ||
          realm.ownDataProperty(holder, key);
        if (known && !found.isChanged) store();
        else
          each([true, false], (allowed) => {
            if (allowed) store();
          });
        return;
      }
      const { property } = found;
      if ("get" in property) {
        if (property.set !== undefined) call(property.set, receiver, argumentsOf(value), at);
      } else if (property.writable) store();
    });
  }

  /** An ordinary data write neither calls a setter on the receiver nor checks its prototype. */
  function writeReceiver(object: AbstractObject, key: string, value: Value): void {
    if (object.frozen?.holds[0]) return;
    if (isElementKey(key) && setElement(object, key, value)) return;
    each(object.slot(key).holds, (slot) => {
      if (slot === unseen || slot === "hidden") return;
      if (typeof slot === "object") {
        if ("value" in slot && slot.writable) write(object, key, value, slot);
        return;
      }
      if (slot !== "deleted" && realm.protectionOf(object, key)) return;
      const own = slot === "deleted" ? undefined : realm.ownDataProperty(object, key);
      if (!own && slot !== "deleted" && realm.canDelete(object, key)) return;
      write(object, key, value, own ?? plain);
    });
  }

  function setOn(
    target: AbstractObject,
    key: string,
    value: Value,
    at: Node,
    onFailure: "throw" | "ignore",
  ): boolean {
    if (isElementKey(key) && setElement(target, key, value)) return false;
    let runsPlatform = false;
    const candidates = find(target, key);
    for (const candidate of candidates) {
      if (typeof candidate === "string" || !("describedBy" in candidate)) continue;
      const { frozen } = candidate.describedBy;
      if (!frozen || frozen.holds.length < 2) continue;
      // An own member may only exist on the path where its prototype was frozen.
      each(frozen.holds, (isFrozen) => {
        state.assume(frozen, isFrozen);
        if (setOn(target, key, value, at, onFailure)) runsPlatform = true;
      });
      return runsPlatform;
    }
    each(candidates, (found) => {
      const make = () => {
        if (!refuses(target, onFailure)) write(target, key, value, plain);
      };
      if (typeof found === "string") make();
      else if ("describedBy" in found) {
        const { effect, mayLack } = realm.effectOfWrite(found.describedBy, key, at);
        if (found.isChanged) state.write(target.slot(key), [unseen]);
        // What a setter takes, a later read can give back, such as the handler of an event.
        else if (effect === "sets") write(target, key, value, plain, ["skipped"]);
        // [[Set]] checks the inherited descriptor before it creates an own property.
        else if (
          effect === "keeps" ||
          (found.describedBy !== target && found.describedBy.frozen?.holds[0])
        )
          changeProtected(target, key, mayLack, onFailure, make);
        else make();
        runsPlatform ||= !found.isChanged && effect === "sets";
      } else if ("get" in found.property) {
        if (found.property.set !== undefined)
          call(found.property.set, [target], argumentsOf(value), at);
      } else if (found.property.writable) {
        if (found.holder === target) write(target, key, value, found.property);
        else make();
      }
    });
    return runsPlatform;
  }

  /**
   * Changes a member that a browser protects if it has the member. A failure that throws ends the run,
   * so what follows runs only in a browser that lacks the member.
   */
  function changeProtected(
    target: AbstractObject,
    key: string,
    mayLack: boolean,
    onFailure: "throw" | "ignore",
    change: () => void,
  ): void {
    if (onFailure === "throw")
      state.branch([
        () => state.raise(),
        () => {
          change();
          return true;
        },
      ]);
    else
      each(mayLack ? [true, false] : [true], (isRefused) => {
        if (isRefused) skip(target, key);
        else change();
      });
  }

  function write(
    target: AbstractObject,
    key: string,
    value: Value,
    { enumerable, writable, configurable }: Attributes,
    others: readonly Slot[] = [],
  ): void {
    // Putting a member of the platform back where it was takes it nowhere.
    const isAtHome = (it: Thing) => it instanceof AbstractObject && it.origin.member?.prop === key;
    if (identities.isLost(target)) identities.lose(value.filter((it) => !isAtHome(it)));
    const made = value.map((item) => intern({ value: item, enumerable, writable, configurable }));
    state.write(target.slot(key), [...others, ...made]);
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
    changeProperty(target, key, (object) => {
      if (object.frozen?.holds[0] && onFailure === "throw" && descriptor) {
        const accepted = object
          .slot(key)
          .holds.map((slot) => keepsFrozen(object, key, slot, descriptor));
        if (accepted.some((ok) => ok !== false)) {
          if (!accepted.every(Boolean)) state.noteRisk();
          return;
        }
      }
      if (!refuses(object, onFailure)) defineOn(object, key, descriptor, onFailure);
    });
  }

  /** A definition can succeed on a frozen own property when it changes nothing. */
  function keepsFrozen(
    object: AbstractObject,
    key: string,
    slot: Slot,
    descriptor: Descriptor,
  ): boolean | undefined {
    const { configurable, enumerable, writable, value, get, set } = descriptor;
    if (configurable || writable) return false;
    if (slot === unseen || slot === "hidden") return;
    const same = (current: Thing, next?: Value) => {
      if (!next) return true;
      if (current === unseen || next.includes(unseen)) return;
      if (!next.some((item) => Object.is(current, item))) return false;
      return next.length === 1 ? true : undefined;
    };
    // A browser can supply an own property that no visible code defined. A frozen
    // instance cannot define a property that only its prototype has.
    if (typeof slot !== "object") {
      if (slot === "deleted") return false;
      const protection = realm.protectionOf(object, key);
      if (!protection && !realm.canDelete(object, key)) return false;
      if (protection === "constant") {
        // Freezing cannot turn a fixed, non-enumerable value into an accessor.
        if (get || set || enumerable) return false;
      } else if (get || set || enumerable !== undefined) return;
      const member = object.described.get(key)?.member;
      if (value && !member) return false;
      const kept = same(member ?? unseen, value);
      return kept && realm.optional.has(key) ? undefined : kept;
    }
    if (enumerable !== undefined && enumerable !== slot.enumerable) return false;
    if ("value" in slot) return !get && !set && same(slot.value, value);
    if (value || writable !== undefined) return false;
    const matches = [same(slot.get, get), same(slot.set, set)];
    return matches.includes(false) ? false : matches.includes(undefined) ? undefined : true;
  }

  function defineOn(
    target: AbstractObject,
    key: string,
    descriptor: Descriptor | undefined,
    onFailure: "throw" | "ignore",
  ): void {
    if (descriptor?.set) realm.noteSetter(target, key);
    const make = () => redefine(target, key, descriptor, onFailure);
    const { holds } = target.slot(key);
    const isPlatform = holds.some((held) => typeof held === "string" && held !== "deleted");
    const protection = isPlatform && realm.protectionOf(target, key);
    if (protection) {
      // A constant already has all three flags false. Repeating them succeeds and keeps
      // the value. A browser without the constant can still create an own property.
      const keepsConstant =
        protection === "constant" &&
        descriptor &&
        Object.values(descriptor).every((field) => field === false);
      const failure = keepsConstant ? "ignore" : onFailure;
      changeProtected(target, key, realm.optional.has(key), failure, make);
    } else make();
  }

  function redefine(
    target: AbstractObject,
    key: string,
    descriptor: Descriptor | undefined,
    onFailure: "throw" | "ignore",
  ): void {
    const slot = target.slot(key);
    const redefined = slot.holds.map((current): readonly Slot[] => {
      if (!descriptor) return [unseen];
      const existing = current === "absent" ? realm.ownDataProperty(target, key) : current;
      return redefinedSlots(existing, descriptor, onFailure);
    });
    state.write(slot, union(redefined));
  }

  function redefinedSlots(
    existing: Slot | undefined,
    descriptor: Descriptor,
    onFailure: "throw" | "ignore",
  ): readonly Slot[] {
    const known = typeof existing === "object" ? existing : undefined;
    const isAccessor = "get" in descriptor || "set" in descriptor;
    const isFixed = known && !known.configurable && !(known.writable && !isAccessor);
    if (isFixed && onFailure === "ignore") return [known];
    const attributes = {
      enumerable: descriptor.enumerable ?? known?.enumerable ?? false,
      writable: !isAccessor && (descriptor.writable ?? known?.writable ?? false),
      configurable: descriptor.configurable ?? known?.configurable ?? false,
    };
    const accessor = known && "get" in known ? known : { get: undefined, set: undefined };
    if (isAccessor || (known === accessor && !("value" in descriptor || "writable" in descriptor)))
      return (descriptor.get ?? [accessor.get]).flatMap((get) =>
        (descriptor.set ?? [accessor.set]).map((set) => intern({ get, set, ...attributes })),
      );
    if ((existing === unseen || existing === "hidden") && !descriptor.value) return [existing];
    const kept = known && "value" in known ? known.value : undefined;
    return (descriptor.value ?? [kept]).map((value) => intern({ value, ...attributes }));
  }

  /** Gives every member of an object the same state. */
  function fill(object: AbstractObject, slot: Slot): void {
    if (object.frozen) state.write(object.frozen, [false]);
    for (const cell of [object.others, ...object.properties.values()])
      if (cell.holds.length !== 1 || cell.holds[0] !== slot) state.write(cell, [slot]);
  }

  /** Marks the tracked members of an object as written by code that is not visible. */
  function hide(object: AbstractObject): void {
    for (const one of object.oneOf?.holds ?? []) if (one instanceof AbstractObject) hide(one);
    if (object.others.holds[0] !== "hidden") state.write(object.others, ["hidden"]);
    for (const [key, cell] of object.properties)
      if (realm.tracked.has(key) && cell.holds[0] !== "hidden") state.write(cell, ["hidden"]);
  }

  /** Freezing an object fixes its own properties, leaving inherited members and setters in place. */
  function freeze(object: AbstractObject): void {
    if (object.origin.builtin?.endsWith(".prototype")) realm.noteFrozenPrototype();
    if (!object.frozen) {
      object.frozen = new Condition();
      object.frozen.holds = [false];
    }
    state.write(object.frozen, [true]);
    for (const cell of [object.others, ...object.properties.values()])
      state.write(
        cell,
        cell.holds.map((slot) =>
          typeof slot === "object"
            ? intern({ ...slot, writable: false, configurable: false })
            : slot,
        ),
      );
  }

  /** A failed Reflect operation continues with the original member. A throwing write does not. */
  function refuses(object: AbstractObject, onFailure: "throw" | "ignore"): boolean {
    if (!object.frozen?.holds[0]) return false;
    if (onFailure === "ignore") return true;
    state.raise();
    if (state.risk) state.depart();
    return false;
  }

  function remove(
    target: Thing,
    key: string,
    at: Node,
    onFailure: "throw" | "ignore" = "ignore",
  ): void {
    if (trapOf(target)?.("deleteProperty", [[realm.keyValue(key)]], at)) return;
    changeProperty(target, key, (object) => {
      // A strict delete can continue past a built-in constant only where it was missing.
      if (onFailure === "throw" && realm.protectionOf(object, key) === "constant") {
        const slot = object.slot(key);
        if (slot.holds.some((held) => held === "absent" || held === "skipped")) {
          changeProtected(object, key, realm.optional.has(key), onFailure, () => {
            const remaining = slot.holds.map((held) => afterDelete(held, true));
            state.write(slot, [...new Set(remaining)]);
          });
          return;
        }
      }
      if (object.frozen?.holds[0]) return;
      if (isElementKey(key) && setElement(object, key, [undefined])) return;
      const slot = object.slot(key);
      const isGone = realm.canDelete(object, key);
      // A configurable replacement proves this browser never had the constant.
      const isReplacement = (held: Slot) =>
        typeof held === "object" &&
        held.configurable &&
        realm.protectionOf(object, key) === "constant";
      state.write(
        slot,
        slot.holds.map((held) => afterDelete(held, isGone || isReplacement(held))),
      );
    });
  }

  // Keys that are not visible

  /** A write or a delete under a name that is not visible may change any member. */
  function changeAny(target: Thing, after: (held: Slot) => readonly Slot[], added: Value): void {
    const changeAll = (object: AbstractObject) => {
      for (const cell of [object.others, ...object.properties.values()])
        state.write(cell, union([cell.holds, ...cell.holds.map(after)]));
      const { holds } = object.elements;
      if (!holds.includes(unseen)) setList(object, [summarize([...itemsOf(object), added])], false);
      else identities.lose(added);
    };
    change(target, changeAll, ({ properties }) => properties.size > 0);
  }

  function setAny(target: Thing, value: Value): void {
    const slots = value.map((item) => intern({ value: item, ...plain }));
    changeAny(
      target,
      (held) => {
        if (typeof held !== "object") return slots;
        if (!("value" in held) || !held.writable) return [];
        // An ordinary assignment preserves the flags of an existing property.
        return value.map((item) => intern({ ...held, value: item }));
      },
      value,
    );
  }

  /** A new property is non-enumerable unless a definition explicitly requests otherwise. */
  function defineAny(
    target: Thing,
    descriptor: Descriptor | undefined,
    onFailure: "throw" | "ignore" = "throw",
  ): void {
    if (!descriptor) setAny(target, [unseen]);
    else
      changeAny(
        target,
        (held) => redefinedSlots(held, descriptor, onFailure),
        descriptor.value ?? [unseen],
      );
  }

  function removeAny(target: Thing): void {
    changeAny(target, (held) => (typeof held === "object" ? [afterDelete(held)] : []), [undefined]);
  }

  /** What a read under a name that is not visible can give. */
  function getAny(target: Thing, at: Node): Value {
    if (!(target instanceof AbstractObject)) return [unseen];
    const values: Value[] = [[undefined], ...itemsOf(target)];
    for (const one of target.oneOf?.holds ?? []) values.push(getAny(one, at));
    for (const { holds } of target.properties.values())
      for (const held of holds)
        if (typeof held === "object" && held.enumerable)
          values.push("value" in held ? [held.value] : call(held.get, [target], argumentsOf(), at));
    return summarize(values);
  }

  /**
   * The names of an object's own members that an enumeration gives, or all of them. None if only a
   * declared type describes the object.
   */
  function namesOf(
    object: AbstractObject,
    mode: KeySelection = "enumerableStrings",
  ): List | undefined {
    const { elements, origin, others, properties } = object;
    const includeSymbols = mode === "symbols" || mode === "all" || mode === "enumerable";
    const includeNonEnumerable = mode !== "enumerableStrings" && mode !== "enumerable";
    const array =
      origin.iface === "Array" && elements.holds.length === 1 ? elements.holds[0] : unseen;
    if (object.oneOf || (origin.type && array === unseen)) return;
    let isExact = !object.isOpen() && others.holds.every((slot) => slot === "absent");
    const items: Value[] = isExact ? [] : [[unseen]];
    if (array !== unseen && mode !== "symbols") {
      isExact &&= array.isExact;
      if (array.isExact) {
        for (let index = 0; index < array.items.length; index++) items.push([String(index)]);
      } else items.push([unseen]);
      if (includeNonEnumerable) items.push(["length"]);
    }
    const symbols: Value[] = [];
    for (const [key, { holds }] of properties) {
      const isListed = (slot: Slot) =>
        typeof slot === "object"
          ? includeNonEnumerable || slot.enumerable
          : slot === "hidden" || slot === unseen;
      if (/^(?:#|\[\[)/.test(key) || !holds.some(isListed)) continue;
      const value = realm.keyValue(key);
      if (typeof value === "string") {
        if (mode === "symbols") continue;
        items.push([value]);
      } else if (includeSymbols) symbols.push([value]);
      else continue;
      isExact &&= holds.every((slot) => typeof slot === "object" && isListed(slot));
    }
    // Own keys list all strings before symbols, regardless of their insertion order.
    return { items: symbols.length ? items.concat(symbols) : items, isExact };
  }

  // Collections

  function readElement(object: AbstractObject, key: string, at: Node): Value | undefined {
    const element = elementAt(object, key);
    const isKnown = object.elements.holds.every((list) => list === unseen || list.isExact);
    return !element || isKnown ? element : identities.pick(element, at);
  }

  /** Everything that a collection may have. */
  function itemsOf({ elements }: AbstractObject): readonly Value[] {
    return elements.holds.flatMap((list) => (list === unseen ? [] : list.items));
  }

  /** Long lists keep no order, so that growing one in a loop stays linear. */
  function setList(object: AbstractObject, items: readonly Value[], isExact = true): void {
    const isOpen = object.isOpen();
    const isKept = isExact && !isOpen && items.length <= maxElements;
    const all: readonly Value[] = isOpen ? [...items, [unseen]] : items;
    const list = object.elements.listOf(isKept ? items : [summarize(all)], isKept);
    if (identities.isLost(object) || (!isKept && list.items[0].includes(unseen)))
      for (const item of items) identities.lose(item);
    state.write(object.elements, [list]);
  }

  /** Changes an element or the length. Returns false if no visible code made the elements. */
  function setElement(object: AbstractObject, key: string, value: Value): boolean {
    const { elements, properties } = object;
    if (elements.holds.includes(unseen) || properties.has(key)) return false;
    each(elements.holds, (list) => {
      if (list === unseen) return;
      const index = Number(key);
      const [length] = value;
      if (key === "length") {
        const isKnown = value.length === 1 && typeof length === "number" && list.isExact;
        if (isKnown && length <= list.items.length) setList(object, list.items.slice(0, length));
        else setList(object, [...list.items, [undefined]], false);
      } else if (
        !list.isExact ||
        index > list.items.length ||
        (index === list.items.length && !state.certain)
      )
        setList(object, [...list.items, value, [undefined]], false);
      else setList(object, [...list.items.slice(0, index), value, ...list.items.slice(index + 1)]);
    });
    return true;
  }

  /** Copies own enumerable properties, through setters for `Object.assign` or directly for a spread. */
  function copy(
    target: AbstractObject,
    source: Value,
    through: "set" | "define",
    at: Node,
    excluded?: readonly Keys[],
  ): void {
    // Object rest omits the keys already bound, without reading those properties again.
    function include(key: string, take: () => void): void {
      let uncertain = false;
      if (excluded)
        for (const keys of excluded) {
          if (keys !== "any" && !keys.includes(key)) continue;
          if (keys !== "any" && keys.length === 1) return;
          uncertain = true;
        }
      if (!uncertain) take();
      else
        each([true, false], (present) => {
          if (present) take();
        });
    }

    function put(key: string, value: Value): void {
      if (through === "set") set(target, key, value, at, "throw");
      else write(target, key, value, plain);
    }
    each(source, (from) => {
      if (from === unseen) setAny(target, [unseen]);
      if (!(from instanceof AbstractObject)) return;
      trapOf(from)?.("ownKeys", [], at);
      if (from.oneOf) copy(target, from.oneOf.holds, through, at, excluded);
      // A computed key can copy a value back under a name with no slot of its own.
      const properties = [...from.properties];
      if (from.others.holds.some((held) => typeof held === "object")) {
        for (const key of realm.tracked) {
          if (!from.properties.has(key)) properties.push([key, from.others]);
        }
      }
      for (const [key, slot] of properties) {
        include(key, () =>
          each(slot.holds, (held) => {
            if (typeof held !== "object") return;
            if (held.enumerable) put(key, "value" in held ? [held.value] : get(from, key, at));
            else skip(target, key);
          }),
        );
      }
      for (const key of realm.tracked) {
        const { holds } = from.properties.get(key) ?? from.others;
        const isUnknown = holds.includes(unseen) || holds.includes("hidden");
        if (!isUnknown && !holds.includes("absent")) continue;
        include(key, () => {
          for (const found of inherited(from, key)) {
            const isDescribed = typeof found === "object" && "describedBy" in found;
            const supplied =
              isDescribed && found.describedBy === from ? realm.supply(from, key) : undefined;
            // Code that is not visible may have given the source a method of its own. An assignment to
            // an attribute runs the accessor, which stays on the prototype.
            const isOwn = isUnknown && !(isDescribed && realm.isAttribute(found.describedBy, key));
            if (typeof supplied === "object")
              each(supplied.certain && !isUnknown ? [true] : [true, false], (isPresent) => {
                if (isPresent) put(key, supplied.value);
              });
            else if (isOwn) state.write(target.slot(key), ["hidden"]);
            else if (supplied || typeof found === "object") skip(target, key);
          }
        });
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
    ...{ fill, hide, freeze, remove, copy, change },
    ...{ getAny, setAny, defineAny, removeAny, namesOf, itemsOf, setList, intern },
  };
}

export type ObjectModel = ReturnType<typeof createObjectModel>;

function noType(): undefined {
  return undefined;
}

/** The slot of a key. A declared type already says that other code gives the object its members. */
function slotOf(object: AbstractObject, key: string): Cell<Slot> {
  const known = object.properties.get(key);
  if (known) return known;
  return !object.origin.type && object.isOpen(key) ? object.slot(key) : object.others;
}

function trapOf(thing: Thing): Origin["trap"] {
  return thing instanceof AbstractObject ? thing.origin.trap : undefined;
}

/** Whether visible code named the member of an object, or put elements into it. */
function hasOwn(key: string): (object: AbstractObject) => boolean {
  return ({ elements, properties }) =>
    properties.has(key) || (isElementKey(key) && !elements.holds.includes(unseen));
}

/** `isGone` says that the object had the member of the platform itself and let the program delete it. */
function afterDelete(held: Slot, isGone = false): Slot {
  if (held === "deleted" || (typeof held === "object" && !held.configurable)) return held;
  // Code that is not visible may have made the member one that stays.
  return !isGone || held === "hidden" || held === unseen ? "skipped" : "deleted";
}

function isElementKey(key: string): boolean {
  return key === "length" || /^\d+$/.test(key);
}

/** What visible code put at an index, or the length. */
export function elementAt(
  { elements, properties }: AbstractObject,
  key: string,
): Value | undefined {
  if (!isElementKey(key) || properties.has(key)) return;
  const values: Value[] = [];
  for (const list of elements.holds) {
    if (list === unseen) return;
    if (key === "length") values.push([list.isExact ? list.items.length : unseen]);
    else if (list.isExact) values.push(list.items[Number(key)] ?? [undefined]);
    else values.push(...list.items, [undefined]);
  }
  return union(values);
}
