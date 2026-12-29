import type { Node, SpreadElement } from "estree";
import type { PlatformTypes } from "../platform-types";
import type { Child, SourceIndex } from "../source-index";
import type { Context } from "./frames";
import { Machine } from "./machine";
import type { Reads } from "./members";
import { anyArguments } from "./operation";
import type { Region } from "./region";
import { unseen } from "./state";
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
  /** The names of the members that a browser of the target may lack. */
  optional: ReadonlySet<string>,
): Evaluation {
  const machine = new Machine(index, types, region, tracked, optional);
  try {
    // Other files run once the module has run, and so before a function that they call.
    const isLate = region.root.type !== "Program";
    if (isLate) machine.heap.publish();
    const roots = runRoot(machine);
    machine.jobs.run();
    if (!isLate) machine.heap.publish();
    machine.outside.finish(roots);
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
  region,
  sourceCode,
  state,
  statements,
}: Machine): readonly (() => void)[] {
  const { root } = region;
  if (root.type === "Program") {
    statements.complete(() => statements.runAll(region.programBody));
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
  };
  state.turn(run);
  // Another run finds the same state, unless something outlives the first one.
  return region.isClosed ? [] : [run];
}
