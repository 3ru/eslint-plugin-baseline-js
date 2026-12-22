import type { SourceCode } from "eslint";
import type { Node, SpreadElement } from "estree";
import type { PlatformTypes } from "../platform-types";
import { Machine, OutOfSteps } from "./machine";
import type { Reads } from "./members";
import type { AbstractObject, Value } from "./objects";
import { anyArguments } from "./operation";
import { type Path, unseen } from "./state";

export interface Evaluation {
  /** What a member, a pattern property or a global name read, if the place ran on an object. */
  readsAt(node: Node): Reads | undefined;
  /** How many arguments or elements a spread gives, if every run agrees. */
  spreadLength(node: SpreadElement): number | undefined;
}

const nothing: Evaluation = { readsAt: () => undefined, spreadLength: () => undefined };

/**
 * Runs the file over sets of values: the module body, then queued jobs, then every function that code
 * outside the file can call, until another round adds nothing. The work is limited to a fixed number
 * of steps for each token. Past the limit no read has a result. Code that never runs has none either.
 */
export function evaluate(
  sourceCode: SourceCode,
  types: PlatformTypes,
  /** The names of members that a copy has to account for. */
  tracked: ReadonlySet<string>,
): Evaluation {
  const machine = new Machine(sourceCode, types, tracked);
  const { calls, jobs, members, statements } = machine;
  try {
    statements.complete(() => statements.runBody(sourceCode.ast.body, 0, undefined), undefined);
    jobs.run();
    runEntries(machine);
  } catch (error) {
    if (!(error instanceof OutOfSteps)) throw error;
    return nothing;
  }
  return {
    readsAt: (node) => members.readsAt(node),
    spreadLength: (node) => calls.spreadLength(node),
  };
}

/** Runs every function and class that code outside the file can reach, in any order. */
function runEntries({ calls, classes, jobs, model, state, statements }: Machine): void {
  for (const value of statements.exportedValues()) calls.expose(value);
  const instances = new Map<AbstractObject, Value>();
  const entries = new Map<AbstractObject, Path>();
  state.repeat(() => {
    for (const [constructor, { node, prototype }] of classes.entries()) {
      if (instances.has(prototype)) continue;
      const instance = model.collect([true, false], (isMade) =>
        isMade ? classes.construct(constructor, anyArguments, node) : [],
      );
      instances.set(prototype, instance);
    }
    for (const [method, { node, home }] of calls.entries()) {
      const self = (home && instances.get(home)) ?? [home ?? unseen];
      entries.set(method, () => {
        calls.call(method, self, anyArguments, node);
        jobs.run();
        return true;
      });
    }
    return [...entries.values()];
  });
}
