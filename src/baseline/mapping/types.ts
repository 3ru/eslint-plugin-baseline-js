import type { AST, Rule, SourceCode } from "eslint";
import type { Node } from "estree";
import type { OwnRuleName } from "../../utils/delegate-resolver";

/** A rule of ESLint, eslint-plugin-es-x or this plugin that reports the construct. */
export type NamedRule = (
  | { plugin: "core"; rule: string }
  | { plugin: "es-x"; rule: string; checksPrototype?: true }
  | { plugin: "self"; rule: OwnRuleName }
) & { options?: readonly unknown[]; find?: undefined };

/** Finds one construct in the nodes of a type, and returns the node or token to report. */
type Find<T extends Node["type"]> = (
  node: Extract<Node, { type: T }> & Rule.NodeParentExtension,
  sourceCode: SourceCode,
) => Node | AST.Token | false | null | undefined;

export type SyntaxFinder = { readonly [T in Node["type"]]?: Find<T> };

/** A web-features feature, or one of its compatibility keys. */
export interface StatusSource {
  featureId: string;
  compatKey?: string;
}

interface KeyScope {
  compatKey: string;
  subject: string;
  /** An older check of the same source, which speaks alone at the targets that it exceeds. */
  coveredBy?: StatusSource;
}

/**
 * Finds one web-features feature, or the one compatibility key it names.
 * A key has its own Baseline status and a narrower `subject` than the feature that owns it.
 */
export type Delegate = (NamedRule | { find: SyntaxFinder; options?: undefined }) &
  (KeyScope | { [Field in keyof KeyScope]?: undefined });

/** Delegates by web-features ID. */
export type SyntaxMapping = Readonly<Record<string, readonly Delegate[]>>;
