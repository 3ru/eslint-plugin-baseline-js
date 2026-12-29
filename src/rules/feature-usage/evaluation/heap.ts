import type { Node } from "estree";
import { entryOf } from "../memoize";
import { isMaker } from "./aliases";
import { isIdentified } from "./identity";
import { maxElements } from "./limits";
import type { Machine } from "./machine";
import {
  AbstractObject,
  elementAt,
  type KnownBy,
  type Origin,
  type Slot,
  summarize,
  type Thing,
  type Value,
} from "./objects";
import { canSupplyKey } from "./operation";
import { Cell, union, unseen } from "./state";
import { isClass } from "./syntax";

/** Owns every object that the file makes or gets. */
export class Heap {
  private readonly objects: AbstractObject[] = [];
  /** What every member of a new object is. An `eval` can have changed what it inherits. */
  private initial: Slot = "absent";
  /** The name that each symbol gives to a member. */
  private readonly symbols = new Map<AbstractObject, string>();
  /** Whether other files can have what the module exports. */
  private isPublic = false;

  constructor(private readonly machine: Machine) {}

  /** Takes in an object that exists from the start. A place can have got it from the platform. */
  adopt(object: AbstractObject, site?: Node): AbstractObject {
    if (site) this.locate(object, site);
    object.exists.holds = [true];
    object.others.holds = [this.initial];
    this.objects.push(object);
    return object;
  }

  /** The object that a place makes. Running the place again in one activation makes it anew. */
  make(
    site: Node,
    origin: Origin,
    role: unknown = "value",
    knownBy: KnownBy = "place",
  ): AbstractObject {
    const { frames, model, outside, realm, state } = this.machine;
    const made = entryOf(
      frames.current.memory.objects,
      site,
      () => new Map<unknown, AbstractObject>(),
    );
    // The object that the place made before is out of reach from here on.
    if (made.get(role)?.exists.holds.length) outside.run();
    const object = entryOf(made, role, () => {
      const created = new AbstractObject(
        origin,
        knownBy,
        role === "prototype" ? (key) => realm.classKeys.add(key) : undefined,
      );
      // The body of a function or a class stands for the instances and their prototype.
      const isInstance = role === "prototype" || (isClass(site) && role !== "value");
      const body = isInstance && "body" in site ? (site.body as Node | null) : null;
      this.locate(created, body ?? site);
      this.objects.push(created);
      return created;
    });
    object.origin = origin;
    state.write(object.exists, [true]);
    model.fill(object, this.initial);
    return object;
  }

  /** Notes which place stands for an object in the region. */
  private locate(object: AbstractObject, place: Node): void {
    const { region } = this.machine;
    object.place = place;
    object.isOpen = (key) =>
      region.isOpen(place, key) || (this.isPublic && region.isPublished(place));
  }

  /** The file has run. From here on other files can change the objects that it exports. */
  publish(): void {
    const { region, state } = this.machine;
    this.isPublic = true;
    this.machine.spend(this.objects.length);
    for (const { elements, others, place, properties } of this.objects)
      if (place && region.isPublished(place))
        for (const cell of [others, elements, ...properties.values()]) state.open(cell);
  }

  /** The object that stands for those which earlier passes of a loop made at the place of another. */
  adoptEarlier(latest: AbstractObject): AbstractObject {
    const { origin, isOpen, knownBy, mayRefuse, place } = latest;
    const earlier = new AbstractObject(origin, knownBy);
    this.objects.push(earlier);
    return Object.assign(earlier, { isOpen, mayRefuse, place, isSeveral: true });
  }

  /** A declared unique symbol can name a member even when the file never makes the key. */
  declared(node: Node): Origin {
    const { index, types } = this.machine;
    return {
      type: () => types.typeAt(node),
      get key() {
        const symbol = types.symbolKey(node);
        return symbol && canSupplyKey(index, types, node) ? symbol.prop : undefined;
      },
    };
  }

  /** The value of a place that only its declared type describes. */
  typed(node: Node): AbstractObject {
    return this.make(node, this.declared(node), "typed", "type");
  }

  /** What a call of the platform gives. Some calls give an object that exists only since then. */
  resultOf(call: Node): AbstractObject {
    return isMaker(call, this.machine.index) ? this.instance(call) : this.typed(call);
  }

  /** An object that the platform makes at a place. Its declared type describes it. */
  instance(node: Node, iface?: string): AbstractObject {
    return this.make(node, { type: () => this.machine.types.typeAt(node), iface }, "instance");
  }

  /** Makes every member of every object unknown, and with `always` of every later object too. */
  forget(time: "now" | "always", slot: "hidden" | typeof unseen = "hidden"): void {
    const { model, state } = this.machine;
    if (time === "always") this.initial = slot;
    this.machine.spend(this.objects.length);
    this.machine.identity.lose(this.objects);
    for (const object of this.objects) {
      model.fill(object, slot);
      if (object.elements.holds[0] !== unseen) state.write(object.elements, [unseen]);
    }
  }

  /** Code that did not run may have given a member back to the platform, on any object. */
  mayRestore(name: string): void {
    const { state } = this.machine;
    this.machine.spend(this.objects.length);
    for (const { properties } of this.objects) {
      const slot = properties.get(name);
      if (slot?.holds.some((held) => typeof held === "object"))
        state.write(slot, union([slot.holds, ["hidden"]]));
    }
  }

  /** The objects that a value leads to through collections, promises and visible properties. */
  reachableFrom(value: Value): ReadonlySet<AbstractObject> {
    const found = new Set<AbstractObject>();
    const add = (things: Value) => {
      for (const thing of things) if (thing instanceof AbstractObject) found.add(thing);
    };
    add(value);
    for (const object of found) {
      const { elements, oneOf, properties } = object;
      this.machine.spend(1);
      add(this.machine.jobs.resultOf(object));
      if (oneOf) add(oneOf.holds);
      for (const list of elements.holds) if (list !== unseen) list.items.forEach(add);
      for (const { holds } of properties.values())
        for (const slot of holds)
          if (typeof slot === "object") add("value" in slot ? [slot.value] : [slot.get, slot.set]);
    }
    return found;
  }

  /** The objects that only a declared type describes, so that each may be one that has a name. */
  unidentified(): readonly AbstractObject[] {
    return this.objects.filter((object) => !isIdentified(object));
  }

  /** The value of a place that depends on code which did not run. */
  vague(node: Node): AbstractObject {
    return this.make(node, { type: () => this.machine.types.typeAt(node) }, "vague", "nothing");
  }

  setPrototype(target: Thing, prototype: Value): void {
    const { model, realm, state } = this.machine;
    const setOn = (object: AbstractObject) => {
      object.prototype ??= new Cell(realm.prototypesOf(object), object.exists);
      state.write(object.prototype, prototype);
    };
    model.change(target, setOn, (object) => !!object.prototype);
  }

  makeArray(site: Node, items: readonly Value[], role?: unknown): AbstractObject {
    return this.makeList(site, items, true, role);
  }

  /** An array that has the items in this order, or only some of them. */
  makeList(site: Node, items: readonly Value[], isExact: boolean, role?: unknown): AbstractObject {
    const type = () => this.machine.types.typeAt(site);
    const array = this.make(site, { type, iface: "Array" }, role);
    this.machine.model.setList(array, items, isExact);
    return array;
  }

  /** A symbol. No other place makes a key of the same name. */
  makeSymbol(site: Node): AbstractObject {
    const symbol = this.instance(site);
    const key = entryOf(this.symbols, symbol, () => `@@${this.symbols.size}`);
    this.machine.realm.symbols.set(key, symbol);
    symbol.origin = { ...symbol.origin, key };
    return symbol;
  }

  /** The array of a key and a value that an iteration of a collection gives. */
  makeEntry(site: Node, parts: readonly [Value, Value], index = 0): AbstractObject {
    const entry = this.make(site, { iface: "Array" }, `entry ${index}`);
    this.machine.model.setList(entry, parts);
    return entry;
  }

  /** Adds something to a collection at a place that is not known. */
  loosen(collection: AbstractObject, added: Value): void {
    const { model } = this.machine;
    if (collection.elements.holds.includes(unseen)) this.machine.identity.lose(added);
    else model.setList(collection, [...model.itemsOf(collection), added], false);
  }

  /** The items of a collection, if they and their order are known. */
  visibleElements(value: Value): readonly Value[] | undefined {
    const [thing] = value;
    if (value.length === 1 && typeof thing === "string" && thing.length <= maxElements)
      return [...thing].map((letter) => [letter]);
    if (value.length !== 1 || !(thing instanceof AbstractObject)) return;
    const [list, ...others] = thing.elements.holds;
    return !others.length && list !== unseen && list.isExact ? list.items : undefined;
  }

  /** Whether visible code gave some of the values their items. */
  isListed(value: Value): boolean {
    return value.some((it) => it instanceof AbstractObject && !it.elements.holds.includes(unseen));
  }

  /** One item of a collection, whichever it is. */
  anyItem(value: Value, at: Node): Value {
    return this.machine.identity.pick(this.itemsIn(value, at, at), at);
  }

  /** Everything that some collections may have. A place that takes an item can tell its type. */
  itemsIn(value: Value, at: Node, taker?: Node): Value {
    const { model } = this.machine;
    return summarize(
      value.flatMap((thing): readonly Value[] => {
        if (thing instanceof AbstractObject) {
          if (thing.oneOf) return [this.itemsIn(thing.oneOf.holds, at, taker)];
          if (!thing.elements.holds.includes(unseen)) return model.itemsOf(thing);
        }
        return [[taker ? this.typed(taker) : this.itemOf(thing, at)]];
      }),
    );
  }

  /** An element that no visible code put into an array. */
  private itemOf(array: Thing, at: Node): Thing {
    const type = array instanceof AbstractObject ? array.origin.type?.() : undefined;
    const element = this.machine.types.elementOf(type);
    return element ? this.make(at, { type: () => element }, "element", "type") : unseen;
  }

  elementAt(array: Value, index: number, at: Node): Value {
    return union(
      array.map((thing): Value => {
        const element = thing instanceof AbstractObject && elementAt(thing, String(index));
        return element || [this.typed(at)];
      }),
    );
  }

  /** The elements of a tuple type, which gives their number alone. */
  tupleElements(value: Value): readonly Value[] | undefined {
    const [thing] = value;
    const type = thing instanceof AbstractObject ? thing.origin.type?.() : undefined;
    const length = value.length === 1 ? this.machine.types.tupleLength(type) : undefined;
    return length === undefined ? undefined : unseenElements(length);
  }

  /** An array from its elements, or from its length if that is all the constructor gets. */
  makeTypedArray(at: Node, first: Value, isAlone: boolean): AbstractObject {
    const elements = this.visibleElements(first);
    if (elements) return this.makeArray(at, elements);
    if (this.isListed(first)) return this.makeList(at, [this.itemsIn(first, at)], false);
    const [length] = first;
    const isLength = isAlone && first.length === 1 && typeof length === "number";
    if (!isLength || !(length <= maxElements)) return this.instance(at);
    return this.makeArray(at, unseenElements(length));
  }
}

function unseenElements(length: number): readonly Value[] {
  return Array.from({ length }, () => [unseen]);
}
