/** A rule that finds one feature: from eslint-plugin-es-x, ESLint core, or this plugin. */
export interface Delegate {
  plugin: "es-x" | "core" | "self";
  rule: string;
  options?: readonly unknown[];
}

/** Delegates by web-features ID. */
export type SyntaxMapping = Readonly<Record<string, readonly Delegate[]>>;
