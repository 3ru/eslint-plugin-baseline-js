#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { builtinRules } from "eslint/use-at-your-own-risk";
import esx from "eslint-plugin-es-x";
import { features } from "web-features";
import mapping from "../../src/baseline/mapping/syntax.ts";
import { UNDETECTED_KEYS } from "./javascript-keys.mjs";
import { usesOf } from "./key-uses.mjs";
import { findMissingReports } from "./lint-uses.mjs";

/** @typedef {{ baseline?: unknown, baseline_low_date?: string }} Status */
/**
 * @typedef {{
 *   kind: string,
 *   compat_features?: string[],
 *   status?: Status & { by_compat_key?: Record<string, Status> },
 * }} Feature
 */
/**
 * @typedef {{
 *   key: string,
 *   featureId: string,
 *   date: string,
 *   uses: number,
 *   unreportedUses: string[],
 * }} KeyAccount
 */

/**
 * The date a key became Baseline. A key without one is newer than every target.
 * @param {Status} [status]
 */
function baselineDate(status) {
  const date = status?.baseline ? status.baseline_low_date : undefined;
  return date?.replace("≤", "") ?? "9999";
}

/**
 * The `javascript.*` keys that some Baseline target excludes. Every target includes the keys of the
 * first Baseline year, so no diagnostic can depend on those.
 *
 * @param {Readonly<Record<string, Feature>>} source
 */
function excludableKeys(source) {
  const keys = Object.entries(source).flatMap(
    ([featureId, { kind, compat_features = [], status }]) =>
      compat_features
        .filter((key) => kind === "feature" && key.startsWith("javascript."))
        .map((key) => ({
          key,
          featureId,
          date: baselineDate(status?.by_compat_key?.[key] ?? status),
        })),
  );
  const [first] = Object.values(features)
    .flatMap((feature) => (feature.kind === "feature" ? baselineDate(feature.status) : []))
    .sort();
  return keys.filter(({ date }) => date.slice(0, 4) > first.slice(0, 4));
}

/**
 * Lints the uses of each key with the built plugin, at the last target year that excludes the key.
 *
 * @param {Readonly<Record<string, Feature>>} source
 * @returns {Promise<KeyAccount[]>}
 */
export async function accountForJavaScriptKeys(source) {
  const keys = excludableKeys(source);
  const expected = keys.flatMap(({ key, featureId, date }) =>
    usesOf(key).map((use) => ({ featureId, ...use, key, target: Number(date.slice(0, 4)) - 1 })),
  );
  const missing = await findMissingReports(expected);
  return keys.map((account) => ({
    ...account,
    uses: expected.filter(({ key }) => key === account.key).length,
    unreportedUses: missing.filter(({ key }) => key === account.key).map(({ code }) => code),
  }));
}

/** @param {KeyAccount} account */
export function isDetected({ uses, unreportedUses }) {
  return uses > 0 && unreportedUses.length === 0;
}

/** @param {readonly KeyAccount[]} accounts */
export function findProblems(accounts) {
  const byKey = new Map(accounts.map((account) => [account.key, account]));
  const excused = new Set(UNDETECTED_KEYS.flatMap(({ keys }) => keys));
  /** @param {string} key */
  const dateOf = (key) => byKey.get(key)?.date ?? "";
  return {
    missing: accounts.filter((account) => !isDetected(account) && !excused.has(account.key)),
    stale: [...excused].filter((key) => {
      const account = byKey.get(key);
      return !account || isDetected(account);
    }),
    false: UNDETECTED_KEYS.flatMap(({ keys, atLeastAsNew }) =>
      atLeastAsNew ? keys.filter((key) => dateOf(key) > dateOf(atLeastAsNew(key))) : [],
    ),
  };
}

/** @type {Readonly<Record<"core" | "es-x" | "self", (rule: string) => boolean>>} */
const RULE_EXISTS = {
  core: (rule) => builtinRules.has(rule),
  "es-x": (rule) => Object.hasOwn(esx.rules, rule),
  self: (rule) => existsSync(new URL(`../../src/rules/${rule}/index.ts`, import.meta.url)),
};

/** @param {typeof mapping} delegates */
export function findUnknownRules(delegates) {
  return Object.values(delegates)
    .flat()
    .flatMap((delegate) =>
      delegate.find || RULE_EXISTS[delegate.plugin](delegate.rule)
        ? []
        : `${delegate.plugin}/${delegate.rule}`,
    );
}

/** @param {readonly KeyAccount[]} missing @param {string} path */
function writeReport(missing, path) {
  const byFeature = Map.groupBy(missing, ({ featureId }) => featureId);
  const report = [...byFeature].map(([id, keys]) => {
    const feature = features[id];
    return { id, name: "name" in feature ? feature.name : id, keys: keys.map(({ key }) => key) };
  });
  writeFileSync(resolve(path), `${JSON.stringify({ missing: report }, null, 2)}\n`);
}

async function main() {
  const accounts = await accountForJavaScriptKeys(features);
  const problems = findProblems(accounts);
  const outFlag = process.argv.indexOf("--out");
  if (outFlag !== -1) writeReport(problems.missing, process.argv[outFlag + 1]);

  const errors = [
    ...findUnknownRules(mapping).map((rule) => `The rule ${rule} does not exist.`),
    ...problems.missing.map(({ key, featureId, unreportedUses }) =>
      unreportedUses.length > 0
        ? `${key} (${featureId}) is not reported in:\n    ${unreportedUses.join("\n    ")}`
        : `${key} (${featureId}) has no use in key-uses.mjs.`,
    ),
    ...problems.stale.map((key) => `${key} has a reason, but it is reported or does not exist.`),
    ...problems.false.map((key) => `${key} is newer than the symbol in its reason.`),
  ];
  if (errors.length > 0) {
    for (const error of errors) console.error(`[check:mapping] ${error}`);
    console.error(
      "[check:mapping] Detect the key in syntax.ts or manual-descriptors.mjs, or give its reason in javascript-keys.mjs.",
    );
    process.exitCode = 1;
    return;
  }
  const detected = accounts.filter(isDetected).length;
  console.log(
    `[check:mapping] OK (detected=${detected}, undetected=${accounts.length - detected})`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
