import type {
  DoWhileStatement,
  ForInStatement,
  ForOfStatement,
  ForStatement,
  Identifier,
  Node,
  SwitchStatement,
  TryStatement,
  WhileStatement,
  WithStatement,
} from "estree";
import { bindingOf, isTypeSyntax } from "../../../util/ast";
import type { JumpTarget } from "./frames";
import type { Gap } from "./gaps";
import { maxElements, maxRounds } from "./limits";
import type { Machine } from "./machine";
import { AbstractObject, type List, summarize, type Value } from "./objects";
import { applyBinary, truthOf, unanimous } from "./operators";
import { type Path, unseen } from "./state";
import { type FunctionNode, isAmbient } from "./syntax";

type TestedLoop = WhileStatement | DoWhileStatement | ForStatement;

/** How far a loop has got. */
interface Progress {
  /** Whether another pass follows, if that is known. */
  isNext: boolean | undefined;
  /** The number of the current pass, while the passes are told apart. */
  count: number;
}

/** Runs statements, and carries out the jumps between them. */
export class Statements {
  constructor(private readonly machine: Machine) {}

  /** Runs a body to its end, or to an `await`. Returns whether the caller goes on after that. */
  complete(body: Path): boolean {
    const { frames, state } = this.machine;
    const { current } = frames;
    const { returned, task } = current;
    const run = () =>
      state.region((leave) => {
        current.target = { kind: "function", leave };
        return body() && this.leaveFunction([undefined]);
      });
    if (!task?.reject) return run();
    // The caller of an async function gets a rejected promise and no exception.
    const isReached = state.attempt(run, task.reject, task.doubt);
    if (!task.waiting && returned.length) task.settle?.([...new Set(returned)]);
    return isReached;
  }

  /** Returns a value from the current function. */
  leaveFunction(value: Value): false {
    const { current } = this.machine.frames;
    const leave = () => this.leaveFunction(value);
    if (this.leaveTo(({ kind }) => kind === "function", leave)) current.returned.push(...value);
    return false;
  }

  /** Leaves the current function without the `finally` blocks around the statement. */
  suspend(): void {
    let { target } = this.machine.frames.current;
    while (target && target.kind !== "function") target = target.outer;
    target?.leave();
  }

  /**
   * The caller goes on before the code after an `await`. If that code runs at once all the same, the
   * function may end here too.
   */
  mayStop(): void {
    const stop = () => {
      this.suspend();
      return false;
    };
    this.machine.state.branch([stop, () => true]);
  }

  /** Runs the body of a generator from one of its statements. */
  resume({ body }: FunctionNode, start: number): boolean {
    return this.complete(() => this.runAll(body, start));
  }

  /** Runs the statements that the region has of a body, a block, a `case` or a class member. */
  runAll(owner: Node, start = 0): boolean {
    const { generators, region, tasks } = this.machine;
    const statements = region.statementsOf(owner);
    const runOne = (statement: Node, index: number) => {
      this.passGap(owner, index);
      generators.enter(owner, index);
      return this.run(statement);
    };
    if (!tasks.inOrder(statements, runOne, start)) return false;
    this.passGap(owner, statements.length);
    for (const statement of [...statements].reverse()) this.dispose(statement);
    return true;
  }

  /** Disposes of what a `using` declaration holds. */
  private dispose(statement: Node): void {
    if (statement.type !== "VariableDeclaration" || !/using/.test(statement.kind)) return;
    const { bindings, index, protocols } = this.machine;
    for (const { id } of statement.declarations) {
      const variable = id.type === "Identifier" ? index.variableOf(id) : undefined;
      if (variable) protocols.dispose(bindings.cellOf(variable).holds, id);
    }
  }

  /**
   * The region leaves out statements that cannot change the answer. But one of them may throw, fire
   * an event, or run code that is not visible.
   */
  private passGap(owner: Node, index: number): void {
    const { region } = this.machine;
    const statements = region.statementsOf(owner);
    this.passOver(region.gaps.between(owner, statements[index - 1], statements[index]));
  }

  private passOver(gap: Gap): void {
    const { outside, state } = this.machine;
    if (state.isWatching && gap.mayThrow) state.noteRisk();
    outside.passOver(gap);
  }

  /** Runs a part of a statement, unless the region leaves it out. */
  private runPart(part: Node | null | undefined): boolean {
    if (!part) return true;
    if (this.machine.region.has(part)) return this.run(part);
    this.passOver(this.machine.region.gaps.at(part));
    return true;
  }

  /** Runs a statement and returns whether control reaches the next one. */
  run(node: Node): boolean {
    const { frames, generators, index, tasks } = this.machine;
    if (!this.machine.enter(node)) return true;
    const run = () => this.runKind(node);
    const canWait = frames.current.task && index.countTokens(node.range, "await") > 0;
    try {
      return (canWait ? tasks.step(run) : run()) && generators.goesOn();
    } finally {
      this.machine.leave();
    }
  }

  private runKind(node: Node): boolean {
    const { bindings, calls, classes, expressions, state } = this.machine;
    switch (node.type) {
      case "BlockStatement":
        return this.runAll(node);
      case "ExpressionStatement":
        expressions.evaluate(node.expression);
        return true;
      case "VariableDeclaration":
        if (isAmbient(node)) return true;
        for (const declarator of node.declarations) {
          if (!this.machine.region.has(declarator)) continue;
          const { id, init } = declarator;
          if (init) bindings.bind(id, expressions.assertType(expressions.evaluate(init), id));
          else if (node.kind !== "var") bindings.bind(id, [undefined]);
        }
        return true;
      case "ClassDeclaration":
        if (!isAmbient(node)) classes.evaluate(node);
        return true;
      case "FunctionDeclaration": {
        const [variable] = this.machine.index.namesOf(node);
        if (variable) bindings.cellOf(variable);
        else calls.makeFunction(node);
        return true;
      }
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
        return !node.declaration || this.run(node.declaration as Node);
      case "ReturnStatement":
        return this.leaveFunction(
          node.argument ? expressions.evaluate(node.argument) : [undefined],
        );
      case "ThrowStatement":
        this.machine.identity.lose(expressions.evaluate(node.argument));
        return state.raise();
      case "BreakStatement":
        return node.label ? this.jumpTo(node.label.name, "block") : this.jump("loop", "switch");
      case "ContinueStatement":
        return node.label ? this.jumpTo(node.label.name, "iteration") : this.jump("iteration");
      case "IfStatement": {
        const isTrue = expressions.test(node.test);
        const runFor = (isRun: boolean) => () => {
          expressions.assume(node.test, isRun);
          return this.runPart(isRun ? node.consequent : node.alternate);
        };
        return state.branch((isTrue === undefined ? [true, false] : [isTrue]).map(runFor));
      }
      case "LabeledStatement":
        return this.surround("block", node.label.name, () => this.runPart(node.body));
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
        return this.runLoop(node);
      case "ForInStatement":
      case "ForOfStatement":
        return this.runForEach(node);
      case "SwitchStatement":
        return this.runSwitch(node);
      case "TryStatement":
        return this.runTry(node);
      case "WithStatement":
        return this.runWith(node);
      default:
        if (isTypeSyntax(node) || isAmbient(node)) return true;
        if (/Statement$|Declaration$|Block$/.test(node.type)) expressions.evaluateChildren(node);
        else expressions.evaluate(node);
        return true;
    }
  }

  /** Runs the body only if every name in it surely means what it means outside. */
  private runWith(node: WithStatement): boolean {
    const { expressions, heap, realm, sourceCode, state } = this.machine;
    if (!expressions.evaluate(node.object).every(realm.isPresent)) state.noteRisk();
    const names = sourceCode.scopeManager.acquire(node)?.through;
    const isCertain = names?.every(
      ({ identifier }) => bindingOf(identifier as Identifier, sourceCode).holder === "scopes",
    );
    if (isCertain) return this.runPart(node.body);
    this.machine.giveUp(node.body);
    heap.forget("now");
    return true;
  }

  // Jumps

  /** Runs a body that a `break` or a `continue` can leave. */
  private surround(kind: JumpTarget["kind"], label: string | undefined, body: Path): boolean {
    const { state, tasks } = this.machine;
    return tasks.around(body, (part) =>
      state.region((leave) => this.within({ kind, label, leave }, part)),
    );
  }

  /** Runs a body whose jumps can go to a place, or have to pass it. */
  private within(target: JumpTarget, body: Path): boolean {
    const { frames, tasks } = this.machine;
    const { current } = frames;
    const { target: outer } = current;
    current.target = { ...target, outer, rest: tasks.rest };
    try {
      return body();
    } finally {
      current.target = outer;
    }
  }

  private jump(...kinds: JumpTarget["kind"][]): false {
    this.leaveTo(
      ({ kind }) => kinds.includes(kind),
      () => this.jump(...kinds),
    );
    return false;
  }

  private jumpTo(name: string, kind: JumpTarget["kind"]): false {
    this.leaveTo(
      (target) => target.kind === kind && target.label === name,
      () => this.jumpTo(name, kind),
    );
    return false;
  }

  /**
   * Goes to the nearest place that matches, through every `finally` block on the way. Returns false
   * if one of the blocks goes somewhere else. After an `await` in a block, `jump` goes on from it.
   */
  private leaveTo(matches: (target: JumpTarget) => boolean, jump: Path): boolean {
    const { frames, tasks } = this.machine;
    const { current } = frames;
    const { target: start } = current;
    try {
      for (let target = start; target; target = target.outer) {
        if (target.kind === "finally") {
          // The block runs outside its own statement.
          current.target = target.outer;
          if (!tasks.part(target.leave, (rest) => rest() && jump(), target.rest)) return false;
        } else if (matches(target)) {
          target.leave();
          return true;
        }
      }
      return false;
    } finally {
      current.target = start;
    }
  }

  // Loops and branches

  private iterate(loop: Node, body: Path): boolean {
    const { parent } = loop as Node & { parent?: Node };
    const label = parent?.type === "LabeledStatement" ? parent.label.name : undefined;
    return this.surround("iteration", label, body);
  }

  private runLoop(node: TestedLoop): boolean {
    const { frames, tasks } = this.machine;
    const progress: Progress = { isNext: true, count: 0 };
    const init = node.type === "ForStatement" ? node.init : undefined;
    const parts = [() => !init || this.run(init), () => this.runPasses(node, progress)];
    return this.surround("loop", undefined, () =>
      frames.within(frames.pass(node, 0), () => tasks.inOrder(parts, (part) => part())),
    );
  }

  /** Runs the passes of a loop, or the rest of them after an `await` in a body or in a test. */
  private runPasses(
    node: TestedLoop,
    progress: Progress,
    { restOfBody, restOfTest }: { restOfBody?: Path; restOfTest?: Path } = {},
  ): boolean {
    const { expressions, frames, passes, state, tasks } = this.machine;
    const evaluateTest = () => {
      progress.isNext = node.test ? expressions.test(node.test) : true;
      return true;
    };
    const advance = () => {
      if (node.type === "ForStatement" && node.update) expressions.evaluate(node.update);
      return evaluateTest();
    };
    const runBody = (body: Path) =>
      tasks.part(body, (restOfBody) => this.runPasses(node, progress, { restOfBody }));
    const runTest = (test: Path) =>
      tasks.part(test, (restOfTest) => this.runPasses(node, progress, { restOfTest }));
    const iterate = () => this.iterate(node, () => this.runPart(node.body));
    const pass = (body: Path = iterate) => {
      if (!runBody(body)) return false;
      if (progress.count < maxRounds) passes.advance(node, ++progress.count);
      return runTest(() => tasks.step(advance));
    };
    const start = () => {
      if (restOfBody) return pass(restOfBody);
      if (restOfTest) return runTest(restOfTest);
      return node.type === "DoWhileStatement" || runTest(() => tasks.step(evaluateTest));
    };
    return frames.within(frames.current, () => {
      if (!start()) return false;
      while (progress.isNext && progress.count < maxRounds) {
        const { current } = frames;
        const before = state.position;
        if (!pass()) return false;
        // Every later pass does the same, so only a jump ends the loop.
        if (progress.isNext && passes.isIdle(current, before)) return false;
      }
      if (progress.isNext === false) return true;
      let isEndless = progress.isNext === true;
      progress.count = maxRounds;
      passes.advance(node, "latest");
      passes.repeat(() => {
        if (!pass()) return false;
        isEndless = progress.isNext === true && isEndless;
        return true;
      });
      return !isEndless;
    });
  }

  private runForEach(node: ForInStatement | ForOfStatement): boolean {
    const { bindings, expressions, frames, heap, passes, protocols, tasks } = this.machine;
    const isOf = node.type === "ForOfStatement";
    // The iterator of a list takes one turn for a value and one for the promise of it.
    const waitFor = (at: Node, value: Value) =>
      isOf && node.await ? tasks.wait(at, value, 2) : value;
    const items = expressions.evaluate(node.right);
    const { left } = node;
    const target = left.type === "VariableDeclaration" ? left.declarations[0].id : left;
    const visit = (item: () => Value) =>
      this.iterate(node, () =>
        tasks.step(() => {
          bindings.bind(target, waitFor(target, item()));
          return this.runPart(node.body);
        }),
      );
    const names = isOf ? undefined : this.namesIn(items);
    const anyItem = () => {
      if (isOf) return heap.anyItem(items, target);
      return names ? summarize(names.items) : [heap.typed(target)];
    };
    const visitAny = (rest?: Path): boolean => {
      if (rest && !tasks.part(rest, visitAny)) return false;
      passes.within(node, () => passes.repeat(() => tasks.part(() => visit(anyItem), visitAny)));
      return true;
    };
    const visitItem = (item: Value, index: number) =>
      frames.within(frames.pass(node, index), () => visit(() => item));
    const listed = isOf ? heap.visibleElements(items) : names?.isExact ? names.items : undefined;
    const known = listed && listed.length <= maxElements ? listed : undefined;
    // Code of the file runs between the passes and cannot wait for them, so an `await` goes on at once.
    const visitGiven = () =>
      frames.within({ ...frames.current, task: undefined }, () =>
        protocols.iterate(items, node, {
          visit: passes.visitor(node, (item) =>
            visit(() => item.map((it) => (it === unseen ? heap.typed(target) : it))),
          ),
          // Code that closes the iterator runs after the jump out of the loop.
          closed: () => void this.jump("loop"),
        }),
      );
    const visitAll = () => {
      if (isOf && protocols.runsCode(items, node)) return visitGiven();
      return known ? tasks.inOrder(known, visitItem) : visitAny();
    };
    const finish = () => {
      waitFor(node.right, [undefined]);
      return true;
    };
    const parts = [visitAll, () => tasks.step(finish)];
    return this.surround("loop", undefined, () => tasks.inOrder(parts, (part) => part()));
  }

  /** The names that a `for...in` loop gives, from the object and from its visible prototypes. */
  private namesIn(value: Value): List | undefined {
    const [object, ...others] = value;
    if (others.length || !(object instanceof AbstractObject)) return;
    const own = this.machine.model.namesOf(object);
    if (!own || !object.prototype) return own;
    const { holds } = object.prototype;
    const inherited = holds[0] === null ? { items: [], isExact: true } : this.namesIn(holds);
    const isExact = own.isExact && !!inherited?.isExact;
    return { items: [...own.items, ...(inherited?.items ?? [[unseen]])], isExact };
  }

  private runSwitch({ discriminant, cases }: SwitchStatement): boolean {
    const { expressions, state, tasks } = this.machine;
    const value = expressions.evaluate(discriminant);
    const starts: number[] = [];
    let isMatched = false;
    for (const [index, { test }] of cases.entries()) {
      if (!test || isMatched) continue;
      const isEqual = unanimous(applyBinary("===", value, expressions.evaluate(test)), truthOf);
      if (isEqual !== false) starts.push(index);
      isMatched = isEqual === true;
    }
    if (!isMatched) starts.push(cases.findIndex(({ test }) => !test));
    const runFrom = (start: number) =>
      start < 0 || tasks.inOrder(cases, (branch) => this.runAll(branch), start);
    return this.surround("switch", undefined, () =>
      state.branch(starts.map((start) => () => runFrom(start))),
    );
  }

  private runTry(node: TryStatement): boolean {
    const { region, state, tasks } = this.machine;
    const { finalizer } = node;
    const guarded = () => this.runGuarded(node);
    if (!finalizer || !region.has(finalizer)) return guarded();
    const finish = () => this.runPart(finalizer);
    return tasks.around(guarded, (part) => {
      const isReached = state.attempt(
        () => this.within({ kind: "finally", leave: finish }, part),
        () => tasks.part(finish, (rest) => rest() && state.raise()) && state.raise(),
        state.risk,
      );
      return isReached && finish();
    });
  }

  /** Runs the block of a `try`, and the handler for its exceptions. */
  private runGuarded({ block, handler }: TryStatement): boolean {
    const { bindings, heap, state, tasks } = this.machine;
    const run = () => this.runPart(block);
    if (!handler) return run();
    const handle = () => {
      if (handler.param) bindings.bind(handler.param, [heap.typed(handler.param)]);
      return this.runPart(handler.body);
    };
    return tasks.around(run, (part) => state.attempt(part, handle, "arrives"));
  }
}
