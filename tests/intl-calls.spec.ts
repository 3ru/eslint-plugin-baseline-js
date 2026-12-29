import { describe, expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyForCompat } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const options = { includeJsBuiltins: { preset: "safe" } };
const cases = [
  {
    name: "NumberFormat",
    key: "options_parameter.options_notation_parameter",
    option: 'notation: "compact"',
    label: "notation: ...",
  },
  {
    name: "DateTimeFormat",
    key: "options_parameter.options_timeZoneName_parameter.extended_values",
    option: 'timeZoneName: "shortOffset"',
    label: 'timeZoneName: "shortOffset" | "longOffset" | "shortGeneric" | "longGeneric"',
  },
  {
    name: "Collator",
    key: "options_collation_parameter",
    option: 'collation: "emoji"',
    label: "collation: ...",
  },
];

describe.each(cases)("Intl.$name as a function", ({ name, key, option, label }) => {
  const constructorKey = `javascript.builtins.Intl.${name}.${name}`;
  const compatKey = `${constructorKey}.${key}`;
  const target = reportingPolicyForCompat("intl", compatKey);
  const args = `"en", { ${option} }`;
  const call = `Intl.${name}(${args});`;
  const message = (prefix = "") =>
    compatYearPolicyMessage("intl", compatKey, target, `${prefix}Intl.${name}(..., { ${label} })`);
  const lint = (code: string) => lintWithBaseline(code, target, { sourceType: "module" }, options);

  it("checks the position of options after binding a receiver or a locale", async () => {
    const bind = `Intl.${name} = Intl.${name}.bind`;
    expect(await lint(`${bind}(Intl); ${call} new ${call}`)).toEqual([message(), message("new ")]);
    expect(await lint(`${bind}(Intl, "ja"); ${call} new ${call}`)).toEqual([]);
  });

  it("uses the same option status with and without new", async () => {
    expect(await lint(`${call} new ${call}`)).toEqual([message(), message("new ")]);
    expect(await lintWithBaseline(call, target + 1, {}, options)).toEqual([]);
    expect(
      await lintWithBaseline(call, target, {}, { ...options, ignoreFeatures: [compatKey] }),
    ).toEqual([]);
    expect(await lintWithBaseline(call, target, {})).toEqual([]);
  });

  it("reports the constructor just once at an older target", async () => {
    const available = reportingPolicyForCompat("intl", constructorKey);
    const report = compatYearPolicyMessage("intl", constructorKey, available, `'Intl.${name}'`);
    expect(await lintWithBaseline(call, available, {}, options)).toEqual([report]);
  });

  it("follows the original function through aliases and optional calls", async () => {
    const read = `const { ${name}: make } = Intl; Intl.${name} = shim; make(${args});`;
    expect(await lint(read)).toEqual([message()]);
    expect(await lint(`globalThis.Intl["${name}"]?.(${args});`)).toEqual([message()]);
    expect(await lint(`if (missing) Intl.${name} = shim; ${call}`)).toEqual([message()]);
  });

  it("ignores a replaced or shadowed constructor", async () => {
    for (const code of [
      `function local(Intl) { ${call} }`,
      `app.${call}`,
      `Intl.${name} = shim; ${call}`,
      `Object.assign(Intl, { ${name}: shim }); ${call}`,
      `globalThis.Intl = { ${name}: shim }; ${call}`,
      `Intl.${name}.bind(Intl, ${args});`,
    ])
      expect(await lint(code), code).toEqual([]);
  });
});

it("uses only the final option in the second argument", async () => {
  const key =
    "javascript.builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_notation_parameter";
  const target = reportingPolicyForCompat("intl", key);
  const option = '{ notation: "compact" }';
  for (const args of [
    option,
    `...locales, ${option}`,
    `"en", { ...${option}, notation: undefined }`,
  ]) {
    expect(await lintWithBaseline(`Intl.NumberFormat(${args});`, target, {}, options)).toEqual([]);
  }
  expect(
    await lintWithBaseline(`Intl.NumberFormat(...["en"], ${option});`, target, {}, options),
  ).toEqual([expect.stringContaining(key)]);
});

it("keeps other Intl checks on constructors that require new", async () => {
  const feature = "intl-plural-rules";
  const key =
    "javascript.builtins.Intl.PluralRules.PluralRules.options_parameter.options_roundingMode_parameter";
  const target = reportingPolicyForCompat(feature, key);
  const call = 'Intl.PluralRules("en", { roundingMode: "ceil" });';
  expect(await lintWithBaseline(call, target, {}, options)).toEqual([]);
  expect(await lintWithBaseline(`new ${call}`, target, {}, options)).toEqual([
    expect.stringContaining(key),
  ]);
});

it("reports the callable name once in TypeScript", async () => {
  const key =
    "javascript.builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_signDisplay_parameter.negative";
  const target = reportingPolicyForCompat("intl", key);
  const code =
    '(Intl.NumberFormat as typeof Intl.NumberFormat)("en", { signDisplay: "negative" });';
  const messages = await lintTypedSource(code, {
    available: target,
    includeJsBuiltins: { preset: "type-aware", only: ["intl"] },
  });
  const subject = 'Intl.NumberFormat(..., { signDisplay: "negative" })';
  expect(messages).toMatchObject([
    {
      column: 7,
      endColumn: 19,
      message: compatYearPolicyMessage("intl", key, target, subject),
    },
  ]);
});
