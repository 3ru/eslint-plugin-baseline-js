import type { Node } from "estree";
import { entryOf } from "../memoize";
import type { Machine } from "./machine";
import { AbstractObject, type Origin, type Thing, type Value } from "./objects";
import { Cell, unseen } from "./state";

const maxElements = 32;

/** Owns every object that the file makes or gets. */
export class Heap {
  private readonly objects: AbstractObject[] = [];
  /** Set by an `eval`, after which no write is known. */
  private isForgotten = false;

  constructor(private readonly machine: Machine) {}

  /** Takes in an object that exists from the start. */
  adopt(object: AbstractObject): AbstractObject {
    object.exists.holds = [true];
    if (this.isForgotten) object.others.holds = [unseen];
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
    state.write(object.exists, [true]);
    model.fill(object, this.isForgotten ? unseen : "absent");
    return object;
  }

  /** The value of a place that only its declared type describes. */
  typed(node: Node): AbstractObject {
    return this.make(node, { type: () => this.machine.types.typeAt(node) }, "typed");
  }

  /** Makes every member of every object unknown. */
  forget(): void {
    this.isForgotten = true;
    for (const object of this.objects) this.machine.model.fill(object, unseen);
  }

  setPrototype(object: Thing, prototype: Value): void {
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
    if (!elements || elements.length > maxElements) {
      state.write(array.elements, [unseen]);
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
