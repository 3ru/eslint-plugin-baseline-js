import type { Node } from "estree";
import { entryOf } from "../memoize";
import { maxElements } from "./limits";
import type { Machine } from "./machine";
import { AbstractObject, type Origin, type Slot, type Thing, type Value } from "./objects";
import { Cell, unseen } from "./state";

/** Owns every object that the file makes or gets. */
export class Heap {
  private readonly objects: AbstractObject[] = [];
  /** Orders the times when objects are made and arrays change. */
  private clock = 0;
  /** What every member of a new object is. An `eval` can have changed any of them. */
  private initial: Slot = "absent";

  constructor(private readonly machine: Machine) {}

  /** Takes in an object that exists from the start. */
  adopt(object: AbstractObject): AbstractObject {
    object.exists.holds = [true];
    object.others.holds = [this.initial];
    this.objects.push(object);
    return object;
  }

  /** The object that a place makes. Running the place again in one activation makes it anew. */
  make(site: Node, origin: Origin, role: unknown = "value"): AbstractObject {
    const { frames, model, realm, state } = this.machine;
    const made = entryOf(
      frames.current.memory.objects,
      site,
      () => new Map<unknown, AbstractObject>(),
    );
    const object = entryOf(made, role, () => {
      const created = new AbstractObject(
        origin,
        role === "prototype" ? (key) => realm.classKeys.add(key) : undefined,
      );
      this.objects.push(created);
      return created;
    });
    object.origin = origin;
    object.madeAt = ++this.clock;
    state.write(object.exists, [true]);
    model.fill(object, this.initial);
    return object;
  }

  /** The value of a place that only its declared type describes. */
  typed(node: Node): AbstractObject {
    const object = this.make(node, { type: () => this.machine.types.typeAt(node) }, "typed");
    object.isTyped = true;
    return object;
  }

  /** Makes every member of every object unknown, and with `unseen` of every later object too. */
  forget(slot: "hidden" | typeof unseen): void {
    const { model, state } = this.machine;
    if (slot === unseen) this.initial = unseen;
    state.isLossy = true;
    this.machine.spend(this.objects.length);
    for (const object of this.objects) {
      model.fill(object, slot);
      if (object.elements.holds[0] !== unseen) state.write(object.elements, [unseen]);
    }
  }

  /** Makes the contents of an object unknown, because the region leaves out what writes them. */
  blur(thing: Thing): void {
    if (!(thing instanceof AbstractObject)) return;
    if (!thing.origin.type) this.machine.model.fill(thing, "hidden");
    this.machine.state.write(thing.elements, [unseen]);
  }

  /** Prepares a write to a value that may be any object after some location lost what it held. */
  beforeWrite(target: Thing): void {
    const isObject = target instanceof AbstractObject;
    const isUnknown = target === unseen || (isObject && target.isTyped);
    if ((isObject && target.isVague) || (this.machine.state.isLossy && isUnknown))
      this.forget("hidden");
  }

  /** The value of a place that depends on code which did not run. */
  vague(node: Node): AbstractObject {
    const object = this.typed(node);
    object.isVague = true;
    return object;
  }

  setPrototype(object: Thing, prototype: Value): void {
    this.beforeWrite(object);
    if (!(object instanceof AbstractObject)) return;
    object.prototype ??= new Cell(this.machine.realm.prototypesOf(object), object.exists);
    this.machine.state.write(object.prototype, prototype);
  }

  makeArray(site: Node, elements: readonly Value[], role?: unknown): AbstractObject {
    const array = this.make(site, { type: () => this.machine.types.typeAt(site) }, role);
    this.setElements(array, elements);
    return array;
  }

  /** Long arrays keep no elements, so that growing one in a loop stays linear. */
  setElements(array: AbstractObject, elements: readonly Value[] | undefined): void {
    const { state } = this.machine;
    array.filledAt = ++this.clock;
    if (!elements || elements.length > maxElements) {
      this.loseElements(array, elements);
      return;
    }
    // An equal list is the same list, so that a repeated write leaves the state as it was.
    const known = array.elements.holds.find(
      (list) =>
        list !== unseen &&
        list.length === elements.length &&
        list.every((value, index) => isSameValue(value, elements[index])),
    );
    state.write(array.elements, [known ?? elements]);
  }

  /** Makes the elements unknown. An unknown object can be one of them from then on. */
  loseElements(array: AbstractObject, elements: readonly Value[] = []): void {
    const { state } = this.machine;
    const known = array.elements.holds.flatMap((list) => (list === unseen ? [] : list));
    const isObject = (thing: Thing) => thing instanceof AbstractObject;
    if ([...known, ...elements].some((value) => value.some(isObject))) state.isLossy = true;
    if (array.elements.holds[0] !== unseen) state.write(array.elements, [unseen]);
  }

  /** Adds elements. An object made again since the last call is another one than the list has. */
  append(array: AbstractObject, elements: readonly Value[], added: readonly Value[]): void {
    const known = new Set(elements.flat());
    for (const thing of added.flat())
      if (thing instanceof AbstractObject && known.has(thing) && thing.madeAt > array.filledAt)
        thing.mayRefuse = true;
    this.setElements(array, [...elements, ...added]);
  }

  visibleElements(value: Value): readonly Value[] | undefined {
    const [thing] = value;
    if (value.length !== 1 || !(thing instanceof AbstractObject)) return;
    const { holds } = thing.elements;
    return holds.length === 1 && holds[0] !== unseen ? holds[0] : undefined;
  }

  elementAt(array: Value, index: number, at: Node): Value {
    const elements = this.visibleElements(array);
    return elements ? (elements[index] ?? [undefined]) : [this.typed(at)];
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
    const [length] = first;
    const isLength = isAlone && first.length === 1 && typeof length === "number";
    if (!isLength || !(length <= maxElements)) return this.typed(at);
    return this.makeArray(at, unseenElements(length));
  }
}

function unseenElements(length: number): readonly Value[] {
  return Array.from({ length }, () => [unseen]);
}

function isSameValue(a: Value, b: Value): boolean {
  return a.length === b.length && a.every((thing, index) => Object.is(thing, b[index]));
}
