import type { Node } from "estree";
import { memoize } from "../memoize";
import type { Callers } from "./callers";
import { mayThrow } from "./syntax";

/** Code that an evaluation passes over, and what may happen there. */
export interface Gap {
  readonly mayThrow: boolean;
  /** Whether it may run code that is not visible. */
  readonly leavesFile: boolean;
  /** The parts of it that may fire an event. */
  readonly firing: readonly Node[];
}

/** Knows what the statements of a file may do that a region leaves out. Every region asks for them. */
export class Gaps {
  constructor(private readonly callers: Callers) {}

  /** A part of a statement, or a function. */
  readonly at = memoize((code: Node): Gap => {
    const { callers } = this;
    return {
      get mayThrow() {
        return mayThrow(code);
      },
      get leavesFile() {
        return callers.leavesFile(code);
      },
      get firing() {
        return callers.mayFire(code) ? [code] : [];
      },
    };
  });

  /** What stands between two statements of a list, or before the first one, or after the last one. */
  between(owner: Node, before: Node | undefined, after: Node | undefined): Gap {
    const { firing, leaving, places, statements, throwing } = this.listAt(owner);
    const start = before ? (places.get(before) ?? -1) + 1 : 0;
    const end = (after && places.get(after)) ?? statements.length;
    return {
      get mayThrow() {
        return throwing.find(start, end) !== undefined;
      },
      get leavesFile() {
        return leaving.find(start, end) !== undefined;
      },
      get firing() {
        const found: Node[] = [];
        for (let at = firing.find(start, end); at !== undefined; at = firing.find(at + 1, end))
          found.push(statements[at]);
        return found;
      },
    };
  }

  private readonly listAt = memoize((owner: Node) => {
    const statements = statementsIn(owner);
    const search = (has: (statement: Node) => boolean) => new Search((at) => has(statements[at]));
    return {
      statements,
      places: new Map(statements.map((statement, at) => [statement, at])),
      throwing: search(mayThrow),
      leaving: search((statement) => this.callers.leavesFile(statement)),
      firing: search((statement) => this.callers.mayFire(statement)),
    };
  });
}

/** Looks for the places of a list that have a property, and looks at each place once. */
class Search {
  /** Where to look after each place. A place that has the property leads to itself. */
  private readonly next: number[] = [];

  constructor(private readonly has: (at: number) => boolean) {}

  /** The first place that has the property, from one place on and before another. */
  find(start: number, end: number): number | undefined {
    let at = start;
    while (at < end) {
      this.next[at] ??= this.has(at) ? at : at + 1;
      if (this.next[at] === at) break;
      at = this.next[at];
    }
    // A later search goes past everything that this one looked at.
    for (let place = start; place < at; ) {
      const next = this.next[place];
      this.next[place] = at;
      place = next;
    }
    return at < end ? at : undefined;
  }
}

/** The statements of a body, a block, a `case` or a static block. */
function statementsIn(owner: Node): readonly Node[] {
  const list = "consequent" in owner ? owner.consequent : "body" in owner ? owner.body : [];
  return Array.isArray(list) ? list : [];
}
