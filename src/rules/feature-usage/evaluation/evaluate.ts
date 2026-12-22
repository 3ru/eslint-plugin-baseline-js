import type { Node, SpreadElement } from "estree";
import type { PlatformTypes } from "../platform-types";
import type { Child, SourceIndex } from "../source-index";
import type { Context } from "./frames";
import { Machine } from "./machine";
import type { Reads } from "./members";
import type { AbstractObject, Value } from "./objects";
import { anyArguments } from "./operation";
import type { Region } from "./region";
import { type Path, unseen } from "./state";
import { enclosingFunction, type FunctionNode } from "./syntax";

export interface Evaluation {
  /** What a member, a pattern property or a global name read, if the place ran on an object. */
  readsAt(node: Node): Reads | undefined;
  /** How many arguments or elements a spread gives, if every run agrees. */
  spreadLength(node: SpreadElement): number | undefined;
}

/** The answer when no code of the file decides. */
export const nothing: Evaluation = { readsAt: () => undefined, spreadLength: () => undefined };

/**
 * Runs a region over sets of values: its body, then queued jobs, then every function that code
 * outside the region can call, until another round adds nothing. If that takes too many steps, or if
 * it fails, no read has a result and the declared types answer.
 */
export function evaluate(
  index: SourceIndex,
  types: PlatformTypes,
  region: Region,
  /** The names of members that a copy has to account for. */
  tracked: ReadonlySet<string>,
): Evaluation {
  const machine = new Machine(index, types, region, tracked);
  try {
    const roots = runRoot(machine);
    machine.jobs.run();
    runEntries(machine, roots);
    machine.calls.settle();
  } catch {
    return nothing;
  }
  return {
    readsAt: (node) => machine.members.readsAt(node),
    spreadLength: (node) => machine.calls.spreadLength(node),
  };
}

/** Runs the body of the file, or a function that nothing in the region calls. Gives later runs of it. */
function runRoot({
  calls,
  frames,
  region: { isClosed, root },
  sourceCode,
  statements,
}: Machine): Path[] {
  if (root.type === "Program") {
    statements.complete(() => statements.runBody(root));
    return [];
  }
  const outer: FunctionNode[] = [];
  for (let owner = enclosingFunction(root as Child); owner; owner = enclosingFunction(owner))
    outer.unshift(owner);
  const context: Context = { self: [unseen] };
  for (const node of outer) {
    const scope = sourceCode.scopeManager.acquire(node, true);
    frames.current = frames.activate(node, node, scope, frames.current, context);
  }
  const { current } = frames;
  const run = () => {
    calls.invoke(root, current, context, anyArguments, root);
    return true;
  };
  run();
  // Another run finds the same state, unless something outlives the first one.
  return isClosed ? [] : [run];
}

/** Runs every function and class that code outside the region can reach, in any order. */
function runEntries(machine: Machine, roots: readonly Path[]): void {
  const { calls, classes, jobs, model, state, statements } = machine;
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
        return true;
      });
    }
    return [...roots, ...entries.values()].map((enter) => () => {
      enter();
      jobs.run();
      return true;
    });
  });
}
