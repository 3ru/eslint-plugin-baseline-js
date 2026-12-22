/** What a location holds when only the declared types can say. */
export const unseen = Symbol("unseen");

/** The set of things a location may hold. Two paths that meet leave the union of what each wrote. */
export class Cell<T> {
  constructor(
    public holds: readonly T[],
    /** Set while the object that owns the location exists. A path without the object adds nothing. */
    readonly owner?: Cell<true>,
  ) {}
}

/** Runs statements and says whether control reaches the statement after them. */
export type Path = () => boolean;

/** The program state: every cell, with a log that lets paths start from the same point. */
export class State {
  write<T>(_cell: Cell<T>, _holds: readonly T[]): void {
    throw new Error("not implemented");
  }

  /** Runs each path from the current state and keeps the union of the states that reach the end. */
  branch(_paths: readonly Path[]): boolean {
    throw new Error("not implemented");
  }

  /** Repeats a path that may run any number of times until another pass adds nothing. */
  repeat(_path: Path): void {
    throw new Error("not implemented");
  }

  /** Runs a body that jumps can leave. `leave` records the state at the jump for the join after it. */
  region(_body: (leave: () => false) => boolean): boolean {
    throw new Error("not implemented");
  }
}
