interface DelegateRule {
  plugin: "es-x" | "core" | "self";
  rule: string;
  options?: readonly unknown[];
}

/**
 * A rule that finds one web-features feature, or the one compatibility key it names.
 * A key has its own Baseline status and a narrower `subject` than the feature that owns it.
 */
export type Delegate = DelegateRule &
  ({ compatKey?: undefined; subject?: undefined } | { compatKey: string; subject: string });

/** Delegates by web-features ID. */
export type SyntaxMapping = Readonly<Record<string, readonly Delegate[]>>;
