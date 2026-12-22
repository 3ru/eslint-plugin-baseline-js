import type { Scope } from "eslint";
import type {
  BlockStatement,
  DoWhileStatement,
  ExportDefaultDeclaration,
  ExportNamedDeclaration,
  Expression,
  ForInStatement,
  ForOfStatement,
  ForStatement,
  Node,
  Program,
  SwitchStatement,
  TryStatement,
  WhileStatement,
} from "estree";
import { isTypeSyntax } from "../../../util/ast";
import { equality } from "./expressions";
import type { JumpTarget } from "./frames";
import type { Machine } from "./machine";
import type { Value } from "./objects";
import { type Path, union } from "./state";
import { isAmbient } from "./syntax";

/** Runs statements, and carries out the jumps between them. */
export class Statements {
  private readonly exported = new Set<Scope.Variable>();

  constructor(private readonly machine: Machine) {}

  /** What the module exports under a name. */
  *exportedValues(): Iterable<Value> {
    for (const variable of this.exported) yield this.machine.bindings.cellOf(variable).holds;
  }

  /** Runs a body to its end, or to the first `await`. */
  complete(body: Path, settle?: (value: Value) => void): void {
    const { current } = this.machine.frames;
    current.isSuspended = false;
    this.machine.state.region((leave) => {
      current.targets.push({ kind: "function", leave });
      if (body()) current.returned.push(undefined);
      current.targets.length = 0;
      return true;
    });
    if (!current.isSuspended) settle?.(union([[], current.returned]));
  }

  /** Runs the body of a function or of the file. */
  runBody(owner: BlockStatement | Program, settle?: (value: Value) => void): boolean {
    return this.runFrom(this.machine.region.statementsOf(owner), 0, settle);
  }

  /** Runs statements in order. An `await` queues the statements after it. */
  private runFrom(
    body: readonly Node[],
    start: number,
    settle: ((value: Value) => void) | undefined,
  ): boolean {
    const { frames, jobs } = this.machine;
    const { current } = frames;
    for (let index = start; index < body.length; index++) {
      if (!this.run(body[index])) return false;
      const { awaited } = current;
      if (!awaited) continue;
      current.awaited = undefined;
      current.isSuspended = true;
      const resume = () => this.complete(() => this.runFrom(body, index + 1, settle), settle);
      jobs.afterwards(awaited, () => frames.within(current, resume));
      return false;
    }
    return true;
  }

  /** Runs the statements that the region has of a block, a `case` or a class member. */
  runAll(owner: Node): boolean {
    const { region, state } = this.machine;
    let [end, last] = owner.range ?? [0, 0];
    const isReached = region.statementsOf(owner).every((statement) => {
      const [start = 0, next = 0] = statement.range ?? [];
      if (state.isWatching) this.noteGap(end, start);
      end = next;
      return this.run(statement);
    });
    if (isReached && state.isWatching) this.noteGap(end, last);
    return isReached;
  }

  /** The region leaves out statements that cannot change the answer, but one of them may throw. */
  private noteGap(start: number, end: number): void {
    const { index, state } = this.machine;
    if (["(", "throw"].some((text) => index.countTokens([start, end], text) > 0)) state.noteRisk();
  }

  /** Runs a part of a statement, unless the region leaves it out. */
  private runPart(part: Node | null | undefined): boolean {
    return !part || !this.machine.region.has(part) || this.run(part);
  }

  /** Runs a statement and returns whether control reaches the next one. */
  run(node: Node): boolean {
    if (!this.machine.enter(node)) return true;
    const isReached = this.runKind(node);
    this.machine.leave();
    return isReached;
  }

  private runKind(node: Node): boolean {
    const { bindings, calls, classes, expressions, frames, state } = this.machine;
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
        return this.exportNames(node);
      case "ExportDefaultDeclaration":
        return this.exportDefault(node);
      case "ReturnStatement":
        frames.current.returned.push(
          ...(node.argument ? expressions.evaluate(node.argument) : [undefined]),
        );
        return this.jump("function");
      case "ThrowStatement":
        // A `try` in the same function gets the state at the jump instead.
        if (!frames.current.targets.some(({ kind }) => kind === "try")) state.noteRisk();
        expressions.evaluate(node.argument);
        return this.jump("try", "function");
      case "BreakStatement":
        return node.label ? this.jumpTo(node.label.name, "block") : this.jump("loop", "switch");
      case "ContinueStatement":
        return node.label ? this.jumpTo(node.label.name, "iteration") : this.jump("iteration");
      case "IfStatement": {
        const isTrue = expressions.test(node.test);
        const paths = [node.consequent, node.alternate];
        if (isTrue !== undefined) return this.runPart(paths[isTrue ? 0 : 1]);
        return state.branch(paths.map((path) => () => this.runPart(path)));
      }
      case "LabeledStatement":
        return this.region("block", node.label.name, () => this.runPart(node.body));
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
        return this.region("loop", undefined, () => this.runLoop(node));
      case "ForInStatement":
      case "ForOfStatement":
        return this.region("loop", undefined, () => this.runForEach(node));
      case "SwitchStatement":
        return this.region("switch", undefined, () => this.runSwitch(node));
      case "TryStatement":
        return this.runTry(node);
      default:
        if (isTypeSyntax(node) || isAmbient(node)) return true;
        if (/Statement$|Declaration$|Block$/.test(node.type)) expressions.evaluateChildren(node);
        else expressions.evaluate(node);
        return true;
    }
  }

  private exportNames({ declaration, source, specifiers }: ExportNamedDeclaration): boolean {
    if (declaration) {
      this.run(declaration);
      this.exportDeclared(declaration);
    }
    for (const { local } of source ? [] : specifiers) {
      const variable =
        local.type === "Identifier" ? this.machine.index.variableOf(local) : undefined;
      if (variable) this.exported.add(variable);
    }
    return true;
  }

  private exportDefault({ declaration }: ExportDefaultDeclaration): boolean {
    const { calls, expressions } = this.machine;
    if (!/Declaration$/.test(declaration.type))
      calls.expose(expressions.evaluate(declaration as Expression));
    else if (!this.run(declaration as Node)) return false;
    this.exportDeclared(declaration as Node);
    return true;
  }

  private exportDeclared(declaration: Node): void {
    for (const variable of this.machine.sourceCode.scopeManager.getDeclaredVariables(declaration))
      this.exported.add(variable);
  }

  // Jumps

  private region(kind: JumpTarget["kind"], label: string | undefined, body: Path): boolean {
    const { targets } = this.machine.frames.current;
    return this.machine.state.region((leave) => {
      const depth = targets.push({ kind, label, leave });
      const isReached = body();
      targets.length = depth - 1;
      return isReached;
    });
  }

  private jump(...kinds: JumpTarget["kind"][]): boolean {
    return this.leaveTo(({ kind }) => kinds.includes(kind));
  }

  private jumpTo(name: string, kind: JumpTarget["kind"]): boolean {
    return this.leaveTo((target) => target.kind === kind && target.label === name);
  }

  private leaveTo(matches: (target: JumpTarget) => boolean): boolean {
    const { targets } = this.machine.frames.current;
    return [...targets].reverse().find(matches)?.leave() ?? false;
  }

  // Loops and branches

  private iterate(loop: Node, body: Path): boolean {
    const { parent } = loop as Node & { parent?: Node };
    const label = parent?.type === "LabeledStatement" ? parent.label.name : undefined;
    return this.region("iteration", label, body);
  }

  private runLoop(node: WhileStatement | DoWhileStatement | ForStatement): boolean {
    const { expressions, state } = this.machine;
    if (node.type === "ForStatement" && node.init) this.run(node.init);
    const { test } = node;
    const pass = () => {
      if (node.type !== "DoWhileStatement" && test) expressions.evaluate(test);
      if (!this.iterate(node, () => this.runPart(node.body))) return false;
      if (node.type === "ForStatement" && node.update) expressions.evaluate(node.update);
      return true;
    };
    if (node.type === "DoWhileStatement") {
      if (!pass()) return false;
      if (expressions.test(node.test) === false) return true;
    }
    state.repeat(() => [pass]);
    return true;
  }

  private runForEach(node: ForInStatement | ForOfStatement): boolean {
    const { bindings, expressions, heap, state } = this.machine;
    const items = expressions.evaluate(node.right);
    const target =
      node.left.type === "VariableDeclaration" ? node.left.declarations[0].id : node.left;
    const runWith = (item: () => Value) =>
      this.iterate(node, () => {
        bindings.bind(target, item());
        return this.runPart(node.body);
      });
    const elements = node.type === "ForOfStatement" ? heap.visibleElements(items) : undefined;
    if (elements) return elements.every((element) => runWith(() => element));
    state.repeat(() => [() => runWith(() => [heap.typed(target)])]);
    return true;
  }

  private runSwitch({ discriminant, cases }: SwitchStatement): boolean {
    const { expressions, state } = this.machine;
    const value = expressions.evaluate(discriminant);
    const starts: number[] = [];
    let isMatched = false;
    for (const [index, { test }] of cases.entries()) {
      if (!test || isMatched) continue;
      const isEqual = equality(value, expressions.evaluate(test));
      if (isEqual !== false) starts.push(index);
      isMatched = isEqual === true;
    }
    if (!isMatched) starts.push(cases.findIndex(({ test }) => !test));
    return state.branch(
      starts.map(
        (start) => () => start < 0 || cases.slice(start).every((branch) => this.runAll(branch)),
      ),
    );
  }

  private runTry({ block, handler, finalizer }: TryStatement): boolean {
    const { bindings, heap, region, state } = this.machine;
    const run = () => {
      let isCompleted = false;
      if (!region.has(block)) this.noteGap(...(block.range ?? [0, 0]));
      this.region("try", undefined, () => {
        isCompleted = this.runPart(block);
        return isCompleted;
      });
      return isCompleted;
    };
    const handle = () => {
      if (handler?.param) bindings.bind(handler.param, [heap.typed(handler.param)]);
      return this.runPart(handler?.body);
    };
    const isReached = handler ? state.attempt(run, handle) : run();
    const isFinished = this.runPart(finalizer) && isReached;
    // What `finally` did stays when an exception goes on to the next handler.
    if (!isFinished && !handler) state.noteRisk();
    return isFinished;
  }
}
