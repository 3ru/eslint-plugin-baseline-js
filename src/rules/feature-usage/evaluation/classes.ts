import type { Class, Expression, NewExpression, Node, PropertyDefinition } from "estree";
import type ts from "typescript";
import { isLanguageObject } from "../member-tables";
import type { Frame } from "./frames";
import type { Machine } from "./machine";
import {
  AbstractObject,
  type Arguments,
  argumentsOf,
  plain,
  type Thing,
  type Value,
} from "./objects";
import { eachKey } from "./operation";
import { type Path, union, unseen } from "./state";
import { type FunctionNode, isAmbient, isFunction } from "./syntax";
import { setDefinition } from "./web-builtins";

/** The constructors whose effect is specified in `builtins`. */
const constructors: ReadonlySet<string> = new Set([
  ...["Promise", "Proxy", "Map", "Set", "WeakMap", "WeakSet", "WeakRef"],
]);

interface ClassRecord {
  readonly node: Class;
  readonly parent: Value | undefined;
  readonly prototype: AbstractObject;
  readonly initializer: FunctionNode | undefined;
  readonly fields: readonly PropertyDefinition[];
  readonly frame: Frame;
}

/** Owns the classes of the file, and what `new` makes. */
export class Classes {
  private readonly records = new Map<AbstractObject, ClassRecord>();
  /** The arguments that made each object of a platform class. */
  private readonly constructed = new Map<Thing, Arguments>();
  private readonly instances = new Set<AbstractObject>();

  constructor(private readonly machine: Machine) {}

  has(classObject: AbstractObject): boolean {
    return this.records.has(classObject);
  }

  entries(): Iterable<[AbstractObject, ClassRecord]> {
    return this.records;
  }

  /** The prototype that the class of a type made, if the class is in the file. */
  prototypeOf(type: ts.Type): AbstractObject | undefined {
    const { types } = this.machine;
    const declarations: readonly unknown[] = types.classesOf(type);
    if (!declarations.length) return;
    const records = [...this.records.values()].reverse();
    return records.find(({ node }) => declarations.includes(types.declarationOf(node)))?.prototype;
  }

  /** The objects of the file that have a prototype on their chain. */
  madeWith(prototype: AbstractObject): Value {
    const isMadeWith = (object: Thing, below: readonly Thing[] = []): boolean =>
      object instanceof AbstractObject &&
      !below.includes(object) &&
      !!object.prototype?.holds.some(
        (next) => next === prototype || isMadeWith(next, [...below, object]),
      );
    return [...this.instances].filter((instance) => isMadeWith(instance));
  }

  argumentsOf(instance: Thing): Arguments | undefined {
    return this.constructed.get(instance);
  }

  evaluate(node: Class): Value {
    const { bindings, calls, expressions, frames, heap, model, statements, types } = this.machine;
    const parent = node.superClass ? expressions.evaluate(node.superClass) : undefined;
    const classObject = heap.make(node, { type: () => types.typeAt(node) });
    const prototype = heap.make(node, {}, "prototype");
    if (parent) {
      heap.setPrototype(classObject, parent);
      heap.setPrototype(
        prototype,
        model.collect(parent, (thing) => model.get(thing, "prototype", node)),
      );
    }
    model.define(prototype, "constructor", { value: [classObject], writable: true });
    model.define(classObject, "prototype", { value: [prototype] });
    bindings.declare(node, [classObject]);
    let initializer: FunctionNode | undefined;
    const fields: PropertyDefinition[] = [];
    const statics: Path[] = [];
    for (const member of node.body.body) {
      if (member.type === "StaticBlock") {
        statics.push(() => statements.runAll(member));
      } else if (member.type === "MethodDefinition") {
        const home = member.static ? classObject : prototype;
        if (member.kind === "constructor") initializer = member.value;
        else this.defineMethod(home, member, calls.makeFunction(member.value, home), false);
      } else if (member.type === "PropertyDefinition" && !isAmbient(member)) {
        if (!member.static) fields.push(member);
        else statics.push(() => this.defineField([classObject], member));
      }
    }
    const frame = frames.current;
    this.records.set(classObject, { node, parent, prototype, initializer, fields, frame });
    const context = { self: [classObject], home: classObject };
    frames.within(frames.activate(node, node, null, frame, context), () => {
      for (const member of node.body.body) this.decorate(member, classObject);
      for (const initialize of statics) initialize();
    });
    const decorated = this.decorate(node, classObject);
    if (decorated[0] !== classObject) bindings.declare(node, decorated);
    return decorated;
  }

  /** Runs the decorators of a class or a member. Returns the class, or what replaces it. */
  private decorate(node: Node, classObject: AbstractObject): Value {
    const { calls, expressions, heap, model } = this.machine;
    const { decorators = [] } = node as { decorators?: { expression: Expression }[] };
    let current: Value = [classObject];
    for (const { expression } of [...decorators].reverse()) {
      const addInitializer = heap.make(expression, {
        type: () => undefined,
        invoke: (_self, { values: [callbacks = []] }, at) =>
          model.collect(callbacks, (callback) =>
            calls.call(callback, [classObject], argumentsOf(), at),
          ),
      });
      const context = heap.make(expression, {}, "context");
      model.define(context, "addInitializer", { value: [addInitializer] });
      const isClass = node.type === "ClassDeclaration" || node.type === "ClassExpression";
      const args = argumentsOf(isClass ? current : [heap.typed(node)], [context]);
      const results = model.collect(expressions.evaluate(expression), (callee) =>
        calls.call(callee, [undefined], args, expression),
      );
      const replaced = results.filter((thing) => thing !== undefined);
      if (isClass && replaced.length) current = replaced;
    }
    return current;
  }

  defineMethod(
    target: AbstractObject,
    node: { kind: string; computed: boolean; key: Node },
    method: AbstractObject,
    enumerable: boolean,
  ): void {
    const { members, model } = this.machine;
    const field = node.kind === "get" || node.kind === "set" ? node.kind : "value";
    const attributes = {
      enumerable,
      configurable: true,
      ...(field === "value" && { writable: true }),
    };
    eachKey(
      this.machine,
      members.keysOf(node),
      (key) => model.define(target, key, { [field]: [method], ...attributes }),
      () => model.setAny(target, [field === "value" ? method : unseen]),
    );
  }

  private defineField(target: Value, node: PropertyDefinition): boolean {
    const { expressions, members, model } = this.machine;
    // A name, a constant or a function runs nothing, so that no region needs to have it.
    const isInert = /^(?:Identifier|Literal)$|Function/.test(node.value?.type ?? "");
    const isRun = isInert || this.machine.region.has(node);
    let value: Value = [node.value ? unseen : undefined];
    if (isRun && node.value) value = expressions.evaluate(node.value);
    const keys = members.keysOf(node);
    model.each(target, (thing) => {
      if (!(thing instanceof AbstractObject)) return;
      eachKey(
        this.machine,
        keys,
        (key) => model.write(thing, key, value, plain),
        () => model.setAny(thing, value),
      );
    });
    return true;
  }

  evaluateNew(node: NewExpression): Value {
    const { calls, expressions, model } = this.machine;
    const callees = expressions.evaluate(node.callee);
    const args = calls.evaluateArguments(node.arguments);
    return model.collect(callees, (callee) => this.construct(callee, args, node));
  }

  construct(callee: Thing, args: Arguments, at: Node): Value {
    const { calls, document, heap, model } = this.machine;
    this.machine.spend(1);
    if (callee instanceof AbstractObject) {
      if (callee.origin.construct) return callee.origin.construct(args, at);
      if (callee.oneOf)
        return model.collect(callee.oneOf.holds, (it) => this.construct(it, args, at));
    }
    const isVisible =
      callee instanceof AbstractObject && (this.records.has(callee) || calls.isClosure(callee));
    if (!isVisible) return this.constructPlatform(callee, args, at);
    const instance = heap.make(at, {}, callee);
    this.instances.add(instance);
    const definition = document.defined.get(callee);
    if (definition) setDefinition(this.machine, instance, definition);
    heap.setPrototype(instance, model.get(callee, "prototype", at));
    // An object that the constructor returns takes the place of the instance.
    const returned = this.initialize(callee, instance, args, at).map((thing) =>
      thing instanceof AbstractObject ? thing : instance,
    );
    return returned.length ? union([returned]) : [instance];
  }

  private constructPlatform(callee: Thing, args: Arguments, at: Node): Value {
    const { calls, heap } = this.machine;
    const { origin, others } =
      callee instanceof AbstractObject ? callee : new AbstractObject({}, "nothing");
    const { builtin = "" } = origin;
    const isLanguage = isLanguageObject(builtin);
    if (isLanguage && builtin.endsWith("Array")) {
      const { values, open } = args;
      return [heap.makeTypedArray(at, values[0] ?? [0], !open && values.length < 2)];
    }
    if (constructors.has(builtin)) return calls.call(callee, [undefined], args, at);
    if (callee === unseen || !calls.isPlatform(origin, at)) calls.callUnseen(args, at);
    else {
      if (!isLanguage) calls.mayCallBackNow(origin, args, at);
      calls.callPlatform(args, at, isLanguage ? "language" : "web");
    }
    const instance = heap.instance(at, builtin || undefined);
    this.constructed.set(instance, args);
    // An object made through a proxy can have any member.
    if (!others.holds.includes("absent")) calls.disclose([instance], at);
    return [instance];
  }

  /** Runs the constructors of a class chain on an instance, base class first. Gives what they return. */
  private initialize(callee: Thing, instance: AbstractObject, args: Arguments, at: Node): Value {
    const { bindings, calls, frames, model } = this.machine;
    if (!(callee instanceof AbstractObject)) return [];
    const record = this.records.get(callee);
    if (!record) return calls.isClosure(callee) ? calls.call(callee, [instance], args, at) : [];
    calls.noteRun(record.node);
    const { node, parent, initializer, fields, frame } = record;
    const fieldFrame = frames.activate(at, node, null, frame, { self: [instance] });
    const initializeFields = () =>
      frames.within(fieldFrame, () => {
        for (const field of fields) this.defineField([instance], field);
      });
    const initializeParent = (given: Arguments): Value => {
      const returned = model.collect(parent ?? [], (thing) =>
        this.initialize(thing, instance, given, at),
      );
      initializeFields();
      return returned;
    };
    if (!initializer) return initializeParent(args);
    const start = () => {
      if (!parent) initializeFields();
      if (!parent) bindings.storeProperties(initializer);
    };
    const context = { self: [instance], home: record.prototype, start, initializeParent };
    return calls.invoke(initializer, frame, context, args, at);
  }

  /** Runs `super()` for the constructor that the current code belongs to. */
  initializeParent(args: Arguments): void {
    let owner: Frame | undefined = this.machine.frames.current;
    while (owner && !owner.initializeParent) owner = owner.parent;
    if (!owner?.initializeParent) return;
    owner.initializeParent(args);
    const { block } = owner.scope ?? {};
    if (block && isFunction(block)) this.machine.bindings.storeProperties(block);
  }
}
