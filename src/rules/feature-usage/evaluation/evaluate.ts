import type { SourceCode } from "eslint";
import type { Node } from "estree";
import type { PlatformTypes } from "../platform-types";
import type { PlatformMember } from "./objects";

/** Every member that running the file reads at one place. */
export interface Reads {
  /** At least one read has no visible write behind it, so the declared type answers for it. */
  declared: boolean;
  /** At least one read finds a value that the program supplied, or no value. */
  program: boolean;
  readonly members: Set<PlatformMember>;
}

/**
 * Runs the file once over sets of values: the module body, then queued jobs, then every function
 * that code outside the file can call. Work is limited to a constant number of steps per AST node.
 * Past the limit, and for code that never runs, the result is undefined.
 */
export function evaluate(
  _sourceCode: SourceCode,
  _types: PlatformTypes,
  _tracked: ReadonlySet<string>,
): (read: Node) => Reads | undefined {
  throw new Error("not implemented");
}
