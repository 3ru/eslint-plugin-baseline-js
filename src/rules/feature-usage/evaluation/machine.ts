import type { SourceCode } from "eslint";
import type { Node } from "estree";
import type { PlatformTypes } from "../platform-types";
import type { SourceIndex } from "../source-index";
import { Bindings } from "./bindings";
import { Calls } from "./calls";
import { Classes } from "./classes";
import { Expressions } from "./expressions";
import { Frames } from "./frames";
import { Heap } from "./heap";
import { Jobs } from "./jobs";
import { maxNesting, maxSteps } from "./limits";
import { Members } from "./members";
import { createObjectModel, type ObjectModel } from "./objects";
import { createRealm } from "./realm";
import type { Region } from "./region";
import { State } from "./state";
import { Statements } from "./statements";
import { createDocumentState } from "./web-builtins";

export class OutOfSteps extends Error {}

/**
 * An interpreter that runs a region of a file over sets of values. Each part owns one kind of state
 * and reaches the others through the machine.
 */
export class Machine {
  readonly state: State;
  readonly realm: ReturnType<typeof createRealm>;
  /** The internal methods of objects. */
  readonly model: ObjectModel;
  readonly document = createDocumentState();

  readonly frames: Frames;
  readonly sourceCode: SourceCode;
  readonly heap: Heap;
  readonly members: Members;
  readonly bindings: Bindings;
  readonly calls: Calls;
  readonly classes: Classes;
  readonly jobs: Jobs;
  readonly expressions: Expressions;
  readonly statements: Statements;

  private steps = maxSteps;
  /** How many expressions and statements are under way. */
  private nesting = 0;

  constructor(
    readonly index: SourceIndex,
    readonly types: PlatformTypes,
    readonly region: Region,
    /** The names of members that a copy has to account for. */
    readonly tracked: ReadonlySet<string>,
  ) {
    this.sourceCode = index.sourceCode;
    this.state = new State(this.spend);
    this.frames = new Frames(this);
    this.heap = new Heap(this);
    this.members = new Members(this);
    this.bindings = new Bindings(this);
    this.calls = new Calls(this);
    this.classes = new Classes(this);
    this.jobs = new Jobs(this);
    this.expressions = new Expressions(this);
    this.statements = new Statements(this);
    this.realm = createRealm(
      types,
      tracked,
      {
        adopt: (object) => this.heap.adopt(object),
        beforeWrite: (target) => this.heap.beforeWrite(target),
      },
      (type) => this.classes.prototypeOf(type),
    );
    this.model = createObjectModel(this.state, this.realm, (callee, self, args, at) =>
      this.calls.call(callee, self, args, at),
    );
  }

  readonly spend = (count: number): void => {
    this.steps -= count;
    if (this.steps < 0) throw new OutOfSteps();
  };

  /**
   * Notes that code of the region did not run. It may have written every object and variable that it
   * reaches, and the declared types answer for what it reads.
   */
  giveUp(code: Node): void {
    this.members.skip(code);
    if (!this.region.mayChange(code)) return;
    this.heap.forget("hidden");
    this.bindings.forget();
  }

  /** Starts an expression or a statement, unless too many enclose it. */
  enter(node: Node): boolean {
    this.spend(1);
    if (this.nesting >= maxNesting) {
      this.giveUp(node);
      return false;
    }
    this.nesting++;
    return true;
  }

  leave(): void {
    this.nesting--;
  }
}
