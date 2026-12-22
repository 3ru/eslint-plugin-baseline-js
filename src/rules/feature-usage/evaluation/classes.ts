import type { Class, Expression, NewExpression, Node, PropertyDefinition } from "estree";
import type ts from "typescript";
import { isLanguageObject } from "../member-tables";
import type { Frame } from "./frames";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, argumentsOf, type Thing, type Value } from "./objects";
import { type Path, unseen } from "./state";
import { type FunctionNode, isAmbient } from "./syntax";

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

  constructor(private readonly machine: Machine) {}

  has(constructor: AbstractObject): boolean {
    return this.records.has(constructor);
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

  argumentsOf(instance: Thing): Arguments | undefined {
    return this.constructed.get(instance);
  }

  evaluate(node: Class): Value {
    const { bindings, calls, expressions, frames, heap, model, statements, types } = this.machine;
    const parent = node.superClass ? expressions.evaluate(node.superClass) : undefined;
    const constructor = heap.make(node, { type: () => types.typeAt(node) });
    const prototype = heap.make(node, {}, "prototype");
    if (parent) {
      heap.setPrototype(constructor, parent);
      heap.setPrototype(
        prototype,
        model.collect(parent, (thing) => model.get(thing, "prototype", node)),
      );
    }
    model.define(prototype, "constructor", { value: [constructor], writable: true });
    model.define(constructor, "prototype", { value: [prototype] });
    bindings.declare(node, [constructor]);
    let initializer: FunctionNode | undefined;
    const fields: PropertyDefinition[] = [];
    const statics: Path[] = [];
    for (const member of node.body.body) {
      if (member.type === "StaticBlock") {
        statics.push(() => statements.runAll(member));
      } else if (member.type === "MethodDefinition") {
        const home = member.static ? constructor : prototype;
        if (member.kind === "constructor") initializer = member.value;
        else this.defineMethod(home, member, calls.makeFunction(member.value, home), false);
      } else if (member.type === "PropertyDefinition" && !isAmbient(member)) {
        if (!member.static) fields.push(member);
        else statics.push(() => this.defineField([constructor], member));
      }
    }
    const frame = frames.current;
    this.records.set(constructor, { node, parent, prototype, initializer, fields, frame });
    const context = { self: [constructor], home: constructor };
    frames.within(frames.activate(node, node, null, frame, context), () => {
      for (const member of node.body.body) this.decorate(member, constructor);
      for (const initialize of statics) initialize();
    });
    const decorated = this.decorate(node, constructor);
    if (decorated[0] !== constructor) bindings.declare(node, decorated);
    return decorated;
  }

  /** Runs the decorators of a class or a member. Returns the class, or what replaces it. */
  private decorate(node: Node, constructor: AbstractObject): Value {
    const { calls, expressions, heap, model } = this.machine;
    const { decorators = [] } = node as { decorators?: { expression: Expression }[] };
    let current: Value = [constructor];
    for (const { expression } of [...decorators].reverse()) {
      const addInitializer = heap.make(expression, {
        type: () => undefined,
        invoke: (_self, { values: [callbacks = []] }, at) =>
          model.collect(callbacks, (callback) =>
            calls.call(callback, [constructor], argumentsOf(), at),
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
    for (const key of members.keysOf(node))
      model.define(target, key, { [field]: [method], ...attributes });
  }

  private defineField(target: Value, node: PropertyDefinition): boolean {
    const { expressions, members, model } = this.machine;
    const isRun = this.machine.region.has(node);
    let value: Value = [node.value ? unseen : undefined];
    if (isRun && node.value) value = expressions.evaluate(node.value);
    for (const key of members.keysOf(node))
      model.each(target, (thing) => {
        if (thing instanceof AbstractObject)
          model.write(thing, key, value, { enumerable: true, writable: true, configurable: true });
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
    const { calls, heap, model } = this.machine;
    this.machine.spend(1);
    const isVisible =
      callee instanceof AbstractObject && (this.records.has(callee) || calls.isClosure(callee));
    if (!isVisible) return this.constructPlatform(callee, args, at);
    const instance = heap.make(at, {}, callee);
    heap.setPrototype(instance, model.get(callee, "prototype", at));
    this.initialize(callee, instance, args, at);
    return [instance];
  }

  private constructPlatform(callee: Thing, args: Arguments, at: Node): Value {
    const { calls, heap } = this.machine;
    const { origin, others } = callee instanceof AbstractObject ? callee : new AbstractObject({});
    const { builtin = "" } = origin;
    const isLanguage = isLanguageObject(builtin);
    if (isLanguage && builtin.endsWith("Array")) {
      const { values, open } = args;
      return [heap.makeTypedArray(at, values[0] ?? [0], !open && values.length < 2)];
    }
    if (builtin === "Promise" || builtin === "Proxy")
      return calls.call(callee, [undefined], args, at);
    calls.callPlatform(args, at, isLanguage);
    const instance = heap.typed(at);
    this.constructed.set(instance, args);
    // An object made through a proxy can have any member.
    if (!others.holds.includes("absent")) calls.disclose([instance]);
    return [instance];
  }

  /** Runs the constructors of a class chain on an instance, base class first. */
  private initialize(callee: Thing, instance: AbstractObject, args: Arguments, at: Node): void {
    const { calls, frames, model } = this.machine;
    if (!(callee instanceof AbstractObject)) return;
    const record = this.records.get(callee);
    if (!record) {
      if (calls.isClosure(callee)) calls.call(callee, [instance], args, at);
      return;
    }
    calls.noteRun(record.node);
    const { node, parent, initializer, fields, frame } = record;
    const fieldFrame = frames.activate(at, node, null, frame, { self: [instance] });
    const initializeFields = () =>
      frames.within(fieldFrame, () => {
        for (const field of fields) this.defineField([instance], field);
      });
    const initializeParent = (given: Arguments) => {
      model.each(parent ?? [], (thing) => this.initialize(thing, instance, given, at));
      initializeFields();
    };
    if (!initializer) return initializeParent(args);
    if (!parent) initializeFields();
    const context = { self: [instance], home: record.prototype, initializeParent };
    calls.invoke(initializer, frame, context, args, at);
  }

  /** Runs `super()` for the constructor that the current code belongs to. */
  initializeParent(args: Arguments): void {
    let owner: Frame | undefined = this.machine.frames.current;
    while (owner && !owner.initializeParent) owner = owner.parent;
    owner?.initializeParent?.(args);
  }
}
