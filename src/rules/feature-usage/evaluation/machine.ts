import type { SourceCode } from "eslint";
import type { PlatformTypes } from "../platform-types";
import { Bindings } from "./bindings";
import { Calls } from "./calls";
import { Classes } from "./classes";
import { Expressions } from "./expressions";
import { Frames } from "./frames";
import { Heap } from "./heap";
import { Jobs } from "./jobs";
import { Members } from "./members";
import { createObjectModel, type ObjectModel } from "./objects";
import { createRealm } from "./realm";
import { State } from "./state";
import { Statements } from "./statements";
import { createDocumentState } from "./web-builtins";

export class OutOfSteps extends Error {}

const stepsPerToken = 40;
const maxNesting = 200;

/**
 * An interpreter that runs a file over sets of values. Each part owns one kind of state and reaches
 * the others through the machine.
 */
export class Machine {
  readonly state: State;
  readonly realm: ReturnType<typeof createRealm>;
  /** The internal methods of objects. */
  readonly model: ObjectModel;
  readonly document = createDocumentState();

  readonly frames: Frames;
  readonly heap: Heap;
  readonly members: Members;
  readonly bindings: Bindings;
  readonly calls: Calls;
  readonly classes: Classes;
  readonly jobs: Jobs;
  readonly expressions: Expressions;
  readonly statements: Statements;

  private steps: number;
  /** How many expressions and statements are under way. */
  private nesting = 0;

  constructor(
    readonly sourceCode: SourceCode,
    readonly types: PlatformTypes,
    /** The names of members that a copy has to account for. */
    readonly tracked: ReadonlySet<string>,
  ) {
    this.steps = 1000 + sourceCode.ast.tokens.length * stepsPerToken;
    this.state = new State((count) => this.spend(count));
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
      (object) => this.heap.adopt(object),
      (type) => this.classes.prototypeOf(type),
    );
    this.model = createObjectModel(this.state, this.realm, (callee, self, args, at) =>
      this.calls.call(callee, self, args, at),
    );
  }

  spend(count: number): void {
    this.steps -= count;
    if (this.steps < 0) throw new OutOfSteps();
  }

  /** Starts one expression or statement, unless too many enclose it. */
  enter(): boolean {
    this.spend(1);
    if (this.nesting >= maxNesting) return false;
    this.nesting++;
    return true;
  }

  leave(): void {
    this.nesting--;
  }
}
