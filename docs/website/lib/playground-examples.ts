import { browsers, features } from "web-features";
import { browserLogos } from "./browser-logos";
import type { FeatureCompatibility, PlaygroundExample } from "./editor-lint";

const browserOrder = [
  ["chrome", browserLogos.chrome],
  ["edge", browserLogos.edge],
  ["firefox", browserLogos.firefox],
  ["safari", browserLogos.safari],
  ["chrome_android", browserLogos.chrome],
  ["firefox_android", browserLogos.firefox],
  ["safari_ios", browserLogos.safari],
] as const;

type CompatibilitySource = {
  label: string;
  featureId: string;
  compatKey: string;
  reference: string;
  reason: string;
};

type ExampleSource = CompatibilitySource & {
  id: string;
  filename: PlaygroundExample["filename"];
  code: string;
  alternative: (CompatibilitySource & { code: string }) | null;
};

const sources: readonly ExampleSource[] = [
  {
    id: "url-parse",
    filename: "checkout.js",
    label: "URL.parse()",
    featureId: "url",
    compatKey: "api.URL.parse_static",
    reference:
      "https://developer.mozilla.org/en-US/docs/Web/API/URL/parse_static#browser_compatibility",
    reason: "Safari has supported new URL() since version 14.1 and URL.parse() since version 18.",
    code: `const paymentLink = "https://shop.example/pay";
const url = URL.parse(paymentLink);

if (url) {
  location.assign(url.href);
}`,
    alternative: {
      label: "new URL()",
      featureId: "url",
      compatKey: "api.URL.URL",
      reference: "https://developer.mozilla.org/en-US/docs/Web/API/URL/URL#browser_compatibility",
      reason: "For an invalid link, new URL() throws an error. URL.parse() returns null.",
      code: `const paymentLink = "https://shop.example/pay";
const url = new URL(paymentLink);

location.assign(url.href);`,
    },
  },
  {
    id: "temporal",
    filename: "timestamp.js",
    label: "Temporal.Now.instant()",
    featureId: "temporal",
    compatKey: "javascript.builtins.Temporal.Now.instant",
    reference:
      "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal/Now/instant#browser_compatibility",
    reason: "Safari has no recorded support for Temporal.Now.instant().",
    code: `export function timestamp() {
  const instant = Temporal.Now.instant();
  return instant.toString();
}`,
    alternative: {
      label: "Date.prototype.toISOString()",
      featureId: "date",
      compatKey: "javascript.builtins.Date.toISOString",
      reference:
        "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/toISOString#browser_compatibility",
      reason: "This example uses Date for a UTC timestamp with millisecond precision.",
      code: `export function timestamp() {
  return new Date().toISOString();
}`,
    },
  },
  {
    id: "set-difference",
    filename: "cart.ts",
    label: "difference()",
    featureId: "set-methods",
    compatKey: "javascript.builtins.Set.difference",
    reference:
      "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/difference#browser_compatibility",
    reason: "difference() finds items in the cart that are out of stock.",
    code: `export function unavailable(cart: Set<string>, stock: Set<string>) {
  return cart.difference(stock);
}`,
    alternative: {
      label: "has()",
      featureId: "set",
      compatKey: "javascript.builtins.Set.has",
      reference:
        "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/has#browser_compatibility",
      reason:
        "This version checks each item with has() and returns the same set of out-of-stock items.",
      code: `export function unavailable(cart: Set<string>, stock: Set<string>) {
  return new Set([...cart].filter(item => !stock.has(item)));
}`,
    },
  },
];

function compatibility(source: CompatibilitySource): FeatureCompatibility {
  const feature = features[source.featureId];
  const member = feature?.kind === "feature" && feature.status.by_compat_key?.[source.compatKey];
  if (!member) throw new Error(`Missing Web Features status for ${source.compatKey}`);

  const status =
    member.baseline === "high" ? "widely" : member.baseline === "low" ? "newly" : "limited";
  return {
    name: source.label,
    status,
    reference: source.reference,
    baselineYear: member.baseline_low_date ? Number(member.baseline_low_date.slice(0, 4)) : null,
    reason: source.reason,
    browsers: browserOrder.map(([id, logo]) => ({
      name: browsers[id].name,
      logo,
      version: member.support?.[id] ?? null,
    })),
  };
}

export const playgroundExamples: readonly PlaygroundExample[] = sources.map((source) => ({
  id: source.id,
  filename: source.filename,
  language: source.filename.endsWith(".ts") ? "ts" : "js",
  label: source.label,
  code: source.code,
  compatibility: compatibility(source),
  alternative: source.alternative
    ? { code: source.alternative.code, compatibility: compatibility(source.alternative) }
    : null,
}));
