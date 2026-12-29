import type {
  CallExpression,
  Expression,
  Node,
  SpreadElement,
  TaggedTemplateExpression,
} from "estree";
import { unwrap } from "../../../util/ast";
import { isLanguageObject } from "../member-tables";
import { memoize } from "../memoize";
import { bindingAt, propertyAt } from "../write-effects";
import { builtins } from "./builtins";
import type { Owner } from "./callers";
import type { Context, Frame } from "./frames";
import type { Call } from "./groups";
import { maxCallDepth, maxRounds, maxRuns } from "./limits";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, type Origin, type Thing, type Value } from "./objects";
import { anyArguments, callEach } from "./operation";
import { Cell, union, unseen } from "./state";
import type { FunctionNode } from "./syntax";
import { createTask } from "./tasks";
import { type Callback, callbacksIn, isVisibleFunction, reactionsTo } from "./web-builtins";

export interface Closure {
  readonly node: FunctionNode;
  readonly home: AbstractObject | undefined;
  /** The activation that made the function. */
  readonly frame: Frame;
}

interface Recursion {
  readonly node: FunctionNode;
  readonly activation: Frame;
  readonly self: Cell<Thing>;
  /** Notes another start of the body, in the current state. */
  readonly again: () => void;
  readonly resultOf: () => Value;
}

/** Owns the functions of the file, their runs, and what each call passes. */
export class Calls {
  private readonly closures = new Map<AbstractObject, Closure>();
  /** The functions and classes that ran. */
  private readonly ran = new Set<Node>();
  /** How many times each function ran since the last call that no function made. */
  private readonly runs = new Map<Node, number>();
  /** The functions that are under way, with the arguments of each call. */
  private readonly running = new Map<Node, readonly Arguments[]>();
  /** The runs that stand for every further call of a function that calls itself. */
  private readonly recursions = new Map<Node, Recursion>();
  private readonly spreadLengths = new Map<SpreadElement, number | undefined>();
  private depth = 0;

  constructor(private readonly machine: Machine) {}

  isClosure(thing: Thing): boolean {
    return thing instanceof AbstractObject && this.closures.has(thing);
  }

  closureOf(object: AbstractObject): Closure | undefined {
    return this.closures.get(object);
  }

  /** Makes an object run a function. */
  close(object: AbstractObject, closure: Closure): void {
    const { frame, home, node } = closure;
    const isArrow = node.type === "ArrowFunctionExpression";
    object.origin = {
      type: () => this.machine.types.typeAt(node),
      invoke: (self, args, at) =>
        this.invoke(node, frame, isArrow ? frame : { self, home }, args, at),
    };
    this.closures.set(object, closure);
  }

  makeFunction(node: FunctionNode, home?: AbstractObject): AbstractObject {
    const { frames, heap, model, outside, region } = this.machine;
    const closure = { node, home, frame: frames.current };
    const make = () => {
      const object = heap.make(node, {});
      this.close(object, closure);
      if (node.type === "ArrowFunctionExpression") return object;
      const prototype = heap.make(node, {}, "prototype");
      model.define(prototype, "constructor", { value: [object], writable: true });
      model.define(object, "prototype", { value: [prototype], writable: true });
      return object;
    };
    if (this.isAlike(node)) return frames.within(frames.outermost, make);
    const object = make();
    if (region.isInvolved(node)) outside.admit(object, closure);
    return object;
  }

  /** Whether every function that a place makes does the same, so that one object can stand for them. */
  private readonly isAlike = memoize((node: FunctionNode) => {
    const { index, region, sourceCode } = this.machine;
    const scope = sourceCode.scopeManager.acquire(node, true);
    return (
      !region.isInvolved(node) &&
      !scope?.through.length &&
      ["this", "super", "arguments"].every((word) => !index.countTokens(node.range, word))
    );
  });

  /** The functions that code outside the file can call, or that no visible code called. */
  *entries(): Iterable<[AbstractObject, Closure]> {
    const { region } = this.machine;
    for (const [method, closure] of this.closures) {
      const { node } = closure;
      if (!region.isInvolved(node)) continue;
      if (region.callerOf(node) !== "never" || !this.ran.has(node)) yield [method, closure];
    }
  }

  call(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    this.machine.spend(1);
    if (this.depth === 0) this.runs.clear();
    if (this.depth >= maxCallDepth) {
      this.machine.giveUp(at);
      return this.skip(args, at);
    }
    this.depth++;
    try {
      return this.enter(callee, self, args, at);
    } finally {
      this.depth--;
    }
  }

  private enter(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    // Code that is not visible gets the receiver like an argument.
    const given = { ...args, values: [self, ...args.values] };
    if (!(callee instanceof AbstractObject)) return this.callUnseen(given, at);
    const { invoke, builtin = "", isLanguage = false } = callee.origin;
    if (invoke) return invoke(self, args, at);
    const operation = builtins.get(builtin);
    if (operation) return operation(this.machine, { self, args, at });
    const isGiven = given.values.flat().some((thing) => thing instanceof AbstractObject);
    const matters = isGiven || this.machine.outside.isWaiting;
    if (matters && !this.isPlatform(callee.origin, at)) return this.callUnseen(given, at);
    if (isGiven && !isLanguage) this.mayCallBackNow(callee.origin, args, at);
    return this.callPlatform(given, at, isLanguage ? "language" : "web");
  }

  /**
   * A name on the global object can belong to an application. Without a type or a platform
   * binding, the call may run a callback before it returns, even one inside an argument.
   */
  mayCallBackNow({ member, path, type }: Origin, args: Arguments, at: Node): void {
    if (!member || !args.values.length || type?.()) return;
    const root = member.isGlobal ? member.prop : path?.split(".")[0];
    if (!root || isLanguageObject(root) || bindingAt("window", root) || propertyAt("window", root))
      return;
    const passed = [...this.machine.heap.reachableFrom(args.values.flat())];
    this.mayRun(callbacksIn(unseen, passed).map((it) => () => this.callBack(it, at)));
  }

  /** Whether the platform has a function. Without a type, the name of the callee tells. */
  isPlatform({ isMethod, member, type }: Origin, at: Node): boolean {
    const { region, types } = this.machine;
    const declared = type?.();
    if (isMethod || declared) return !!isMethod || types.isPlatformFunction(declared);
    const isCall = /^(?:Call|New)Expression$/.test(at.type);
    return !!member || (isCall && region.callers.ownerOf(at as Call) !== "unseen");
  }

  callUnseen(args: Arguments, at: Node): Value {
    this.disclose(args.values.flat(), at);
    const result = this.callPlatform(args, at, "unseen");
    this.machine.outside.run();
    return result;
  }

  /**
   * Code that is not visible may have written any member of the platform objects that it gets. It
   * can call the functions among them from here on.
   */
  disclose(value: Value, at: Node): void {
    const { generators, heap, model, outside, region } = this.machine;
    for (const thing of heap.reachableFrom(value)) {
      const closure = this.closures.get(thing);
      if (closure && region.isInvolved(closure.node)) outside.give(thing, closure);
      else if (generators.has(thing)) outside.giveCode(thing, () => generators.exhaust(thing));
      else if (!closure && isVisibleFunction(thing))
        outside.giveCode(thing, () => this.call(thing, [unseen], anyArguments, at));
      else if (thing.origin.type || thing.prototype) model.hide(thing);
    }
  }

  /**
   * Runs code that is not in the file. Platform code leaves the members of its arguments alone.
   * ECMAScript functions may run a function that they get, and Web APIs run it from a later task.
   */
  callPlatform({ values }: Arguments, at: Node, owner: Owner): Value {
    const { heap, identity, outside, protocols, state } = this.machine;
    const given = values.flat();
    if (!isErrorMade(at)) state.noteRisk();
    this.mayRun(protocols.runsOf(given, at));
    if (owner !== "language") identity.platformRuns++;
    // Making an object of the platform fires no event.
    if (owner === "unseen" || (owner === "web" && at.type !== "NewExpression")) {
      this.mayReact(reactionsTo(this.machine, given, at, owner), at);
      // Without a type nothing shows who listens to an object.
      if (owner === "web" && given.some(isNameless)) outside.run();
    }
    // A Web API runs a callback later, except for the `forEach` of its collections.
    if (owner === "web" && !this.isForEach(at)) this.handOver(given, at);
    else {
      this.release(given);
      this.mayRun(callbacksIn(unseen, given).map((it) => () => this.callBack(it, at)));
    }
    return [heap.resultOf(at)];
  }

  /** Gives values to the platform, which can call the functions among them from a later task. */
  handOver(given: Value, at: Node): void {
    this.release(given);
    const callbacks = callbacksIn(unseen, given).map((it) => () => this.callBack(it, at));
    if (callbacks.length) this.machine.jobs.addTask(() => this.mayRun(callbacks));
  }

  /** The platform can keep what it gets, and change a collection. */
  private release(given: Value): void {
    const { heap, identity } = this.machine;
    identity.lose(given);
    for (const thing of given) if (thing instanceof AbstractObject) heap.loosen(thing, [unseen]);
  }

  callBack({ self, callback }: Callback, at: Node): void {
    this.call(callback, [self], anyArguments, at);
  }

  /** Runs any of the code, or none. */
  mayRun(codes: readonly (() => void)[]): void {
    const paths = codes.map((code) => () => {
      code();
      return true;
    });
    if (paths.length) this.machine.state.branch([() => true, ...paths]);
  }

  /** Runs any of the reactions to an event, or none. An exception in one ends that one alone. */
  mayReact(reactions: readonly Callback[], at: Node): void {
    const { state } = this.machine;
    this.mayRun(
      reactions.map((reaction) => () => {
        const run = () => {
          this.callBack(reaction, at);
          return true;
        };
        state.attempt(run, () => true);
      }),
    );
  }

  private isForEach(at: Node): boolean {
    const callee = at.type === "CallExpression" ? unwrap(at.callee) : at;
    return callee.type === "MemberExpression" && this.machine.index.keyOf(callee) === "forEach";
  }

  /** Counts a run of a class initializer, which no call names. */
  noteRun(node: Node): void {
    this.ran.add(node);
  }

  invoke(node: FunctionNode, closure: Frame, context: Context, args: Arguments, at: Node): Value {
    const { bindings, expressions, frames, jobs, outside, region, sourceCode, state } =
      this.machine;
    const { statements, tasks } = this.machine;
    if (!node.body || !(region.has(node.body) || region.isInvolved(node))) {
      outside.passOver(region.gaps.at(node));
      const result = this.skip(args, at);
      return node.body && !this.returnsValue(node) ? [undefined] : result;
    }
    if (node.generator) return this.makeGenerator(node, closure, context, args, at);
    const recursion = this.recursions.get(node);
    if (recursion) return this.runAgain(recursion, context, args);
    const runs = this.runs.get(node) ?? 0;
    // An entry passes its own node. It always runs, so that every read in the region has a result.
    if (at !== node && runs >= maxRuns) {
      if (region.isInvolved(node)) this.machine.giveUp(node);
      return this.skip(args, at);
    }
    this.runs.set(node, runs + 1);
    this.noteRun(node);
    const around = this.running.get(node) ?? [];
    this.running.set(node, [...around, args]);
    const scope = sourceCode.scopeManager.acquire(node, true);
    const promise = node.async ? jobs.makePromise(at) : undefined;
    const task = promise && createTask(promise);
    const activation = frames.activate(at, node, scope, closure, context, task);
    if (node.type !== "ArrowFunctionExpression") activation.passed = { args, node };
    const start = () => {
      bindings.bindParameters(node, args);
      context.start?.();
    };
    const runBody = () => {
      if (node.body.type === "BlockStatement") return statements.runAll(node.body);
      return tasks.step(() => statements.leaveFunction(expressions.evaluate(node.body)));
    };
    const resultOf = (): Value => (promise ? [promise.promise] : [...new Set(activation.returned)]);
    const runOnce = () =>
      statements.complete(() => {
        start();
        return runBody();
      });
    const runForAll = () => {
      start();
      const self = new Cell(context.self);
      return state.recur((again) => {
        this.recursions.set(node, { node, activation, self, again, resultOf });
        try {
          return statements.complete(runBody);
        } finally {
          this.recursions.delete(node);
        }
      });
    };
    const isBounded = !around.length || (around.length < maxRounds && isNearer(args, around));
    try {
      if (!frames.within(activation, isBounded ? runOnce : runForAll)) state.depart();
    } finally {
      if (around.length) this.running.set(node, around);
      else this.running.delete(node);
    }
    return resultOf();
  }

  /**
   * A function that calls itself with values that nothing visible bounds. One run stands for every
   * further one, and its parameters hold what all of them get.
   */
  private runAgain(recursion: Recursion, context: Context, args: Arguments): Value {
    const { bindings, frames, state } = this.machine;
    const { activation, again, node, resultOf, self } = recursion;
    activation.self = union([activation.self, context.self]);
    if (activation.self.length > self.holds.length) state.write(self, activation.self);
    state.branch([
      () => true,
      () => {
        frames.within(activation, () => bindings.bindParameters(node, args));
        return true;
      },
    ]);
    again();
    return resultOf();
  }

  /** A call of a generator function runs none of its body. */
  private makeGenerator(
    node: FunctionNode,
    closure: Frame,
    context: Context,
    args: Arguments,
    at: Node,
  ): Value {
    const { bindings, frames, generators, sourceCode } = this.machine;
    this.noteRun(node);
    const scope = sourceCode.scopeManager.acquire(node, true);
    const frame = frames.activate(at, node, scope, closure, context);
    frame.passed = { args, node };
    frames.within(frame, () => bindings.bindParameters(node, args));
    return generators.make(node, frame, at);
  }

  private returnsValue(node: FunctionNode): boolean {
    const { index } = this.machine;
    return (
      node.body.type !== "BlockStatement" ||
      !!node.async ||
      !!node.generator ||
      index
        .nodesOwnedBy(node, "return")
        .some((statement) => statement.type === "ReturnStatement" && !!statement.argument)
    );
  }

  /** Leaves out a call. Its arguments go out of view, and the declared type describes its result. */
  private skip({ rest = [], values }: Arguments, at: Node): Value {
    const { heap, identity, state } = this.machine;
    identity.lose([...values.flat(), ...rest]);
    state.noteRisk();
    return [heap.vague(at)];
  }

  evaluateArguments(nodes: readonly (Expression | SpreadElement | null)[]): Arguments {
    const { expressions, heap, protocols, state } = this.machine;
    const values: Value[] = [];
    /** What the arguments can be from the first spread on that gives an unknown number of them. */
    let rest: Value | undefined;
    const add = (value: Value) => {
      if (rest) rest = union([rest, value]);
      else values.push(value);
    };
    for (const node of nodes) {
      if (node?.type !== "SpreadElement") {
        add(node ? expressions.evaluate(node) : [undefined]);
        continue;
      }
      const given = protocols.toList(expressions.evaluate(node.argument), node);
      const elements = heap.visibleElements(given) ?? heap.tupleElements(given);
      const known = this.spreadLengths.has(node) ? this.spreadLengths.get(node) : elements?.length;
      this.spreadLengths.set(node, known === elements?.length ? known : undefined);
      if (elements) elements.forEach(add);
      else {
        state.noteRisk();
        rest = union([rest ?? [], heap.itemsIn(given, node.argument)]);
      }
    }
    return { values, open: !!rest, rest };
  }

  /** How many arguments or elements a spread gives, if every run agrees. */
  spreadLength(node: SpreadElement): number | undefined {
    return this.spreadLengths.get(node);
  }

  evaluate(node: CallExpression): Value {
    const { classes, index, model } = this.machine;
    const callee = unwrap(node.callee);
    if (callee.type === "Super") {
      classes.initializeParent(this.evaluateArguments(node.arguments));
      return [undefined];
    }
    const { self, value: callees } = this.evaluateCallee(node.callee);
    const value = this.machine.expressions.passLink(node, callees);
    const args = this.evaluateArguments(node.arguments);
    const isEval = callee.type === "Identifier" && callee.name === "eval";
    if (isEval && !index.variableOf(callee)) this.evaluateCode(args.values[0] ?? []);
    return model.collect(
      value.filter((thing) => thing !== undefined),
      (thing) => this.call(thing, self, args, node),
    );
  }

  evaluateTag({ quasi, tag }: TaggedTemplateExpression): Value {
    const { expressions, heap } = this.machine;
    const { self, value } = this.evaluateCallee(tag);
    const given = quasi.expressions.map((expression) => expressions.evaluate(expression));
    const args = { values: [[heap.typed(quasi)], ...given], open: false };
    return callEach(this.machine, value, self, args, quasi);
  }

  private evaluateCallee(callee: Node): { readonly self: Value; readonly value: Value } {
    const { expressions, members } = this.machine;
    const node = unwrap(callee);
    if (node.type !== "MemberExpression")
      return { self: [undefined], value: expressions.evaluate(callee) };
    let self: Value = [undefined];
    const value = expressions.evaluateChain(callee, () => {
      const member = members.evaluate(node);
      ({ self } = member);
      return member.value;
    });
    return { self, value };
  }

  /** `eval` can write anything, unless its code is visible and names nothing in the file. */
  private evaluateCode(code: Value): void {
    const { bindings, heap, tracked } = this.machine;
    const isHarmless = code.every(
      (text) =>
        typeof text === "string" &&
        !text.match(/[\w$]+/g)?.some((name) => tracked.has(name) || bindings.isDeclared(name)),
    );
    if (isHarmless) return;
    // Code that names a member can also have made it an accessor, which takes later writes.
    heap.forget("always", code.every((text) => typeof text === "string") ? unseen : "hidden");
    bindings.expose();
  }
}

/** Whether an object that the platform has gives neither its name nor a type. */
function isNameless(thing: Thing): boolean {
  return thing instanceof AbstractObject && thing.knownBy === "type" && !thing.origin.type?.();
}

/** Making an error to throw it does not throw another one. */
function isErrorMade(at: Node): boolean {
  if (at.type !== "NewExpression" || at.callee.type !== "Identifier") return false;
  return at.callee.name.endsWith("Error");
}

/** Whether a known primitive changed since the last call, so that a test of it can end a recursion. */
function isNearer({ values }: Arguments, around: readonly Arguments[]): boolean {
  const last = around[around.length - 1];
  return values.some(([value, ...others], index) => {
    const isKnown = !others.length && (typeof value === "number" || typeof value === "string");
    return isKnown && last.values[index]?.[0] !== value;
  });
}
