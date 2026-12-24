import { describe, expect, it } from "vitest";
import { lintWithBaseline, reportingPolicyFor } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyForCompat } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

// Each feature is linted under a policy that reports it whatever its current
// Baseline status is, so the only thing that can silence it is ignoreFeatures.
describe("ignoreFeatures across descriptor-based detection", () => {
  it("skips Web API descriptors when ignored", async () => {
    const code = "const dpr = window.devicePixelRatio;";
    const policy = reportingPolicyFor("devicepixelratio");
    const msgs = await lintWithBaseline(code, policy, {}, { includeWebApis: { preset: "auto" } });
    expect(msgs.some((m) => m.includes("Feature ID: devicepixelratio."))).toBe(true);

    const ignored = await lintWithBaseline(
      code,
      policy,
      {},
      { includeWebApis: { preset: "auto" }, ignoreFeatures: ["devicepixelratio"] },
    );
    expect(ignored.length).toBe(0);
  });

  it("skips JS builtin descriptors when ignored", async () => {
    const code = "Array.fromAsync([]);";
    const policy = reportingPolicyFor("array-fromasync");
    const msgs = await lintWithBaseline(
      code,
      policy,
      {},
      { includeJsBuiltins: { preset: "auto" } },
    );
    expect(msgs.some((m) => m.includes("Feature ID: array-fromasync."))).toBe(true);

    const ignored = await lintWithBaseline(
      code,
      policy,
      {},
      {
        includeJsBuiltins: { preset: "auto" },
        ignoreFeatures: ["array-fromasync"],
      },
    );
    expect(ignored.length).toBe(0);
  });
});

it("a feature ID in ignoreFeatures covers every function of a mapped rule", async () => {
  const code = 'escape("a"); unescape("a");';
  const policy = reportingPolicyFor("escape-unescape");
  await expect(lintWithBaseline(code, policy)).resolves.toHaveLength(2);
  const ignoreFeatures = ["escape-unescape"];
  await expect(lintWithBaseline(code, policy, {}, { ignoreFeatures })).resolves.toEqual([]);
});

describe("ignoreFeatures across checks of one use", () => {
  const code = "(function* (value,) {});";
  const functions = {
    featureId: "functions",
    compatKey: "javascript.grammar.trailing_commas.trailing_commas_in_functions",
    subject: "'Trailing commas in functions'",
  };
  const generators = {
    featureId: "generators",
    compatKey: "javascript.operators.generator_function.trailing_comma",
    subject: "'Trailing commas in generator expressions'",
  };
  const available = Math.min(
    ...[functions, generators].map((it) => reportingPolicyForCompat(it.featureId, it.compatKey)),
  );

  async function reportOfComma(...ignoreFeatures: string[]) {
    const messages = await lintWithBaseline(code, available, {}, { ignoreFeatures });
    return messages.filter((message) => message.startsWith("'Trailing commas"));
  }
  const messageOf = ({ featureId, compatKey, subject }: typeof functions) =>
    compatYearPolicyMessage(featureId, compatKey, available, subject);

  it("leaves the report to the feature that is not ignored", async () => {
    await expect(reportOfComma()).resolves.toEqual([messageOf(functions)]);
    await expect(reportOfComma("functions")).resolves.toEqual([messageOf(generators)]);
    await expect(reportOfComma("generators")).resolves.toEqual([messageOf(functions)]);
    await expect(reportOfComma("functions", "generators")).resolves.toEqual([]);
  });
});

it.each(["run(1,);", "void function (value,) {};"])(
  "ignoreNodeTypes takes a trailing comma for a token: %s",
  async (code) => {
    const compatKey = "javascript.grammar.trailing_commas.trailing_commas_in_functions";
    const available = reportingPolicyForCompat("functions", compatKey);
    const commasWith = async (...ignoreNodeTypes: string[]) => {
      const messages = await lintWithBaseline(code, available, {}, { ignoreNodeTypes });
      return messages.filter((message) => message.startsWith("'Trailing commas"));
    };
    await expect(commasWith("CallExpression", "/Function/")).resolves.toHaveLength(1);
    await expect(commasWith("Punctuator")).resolves.toEqual([]);
  },
);

describe("compat keys in ignoreFeatures", () => {
  const optionalChaining = "javascript.operators.optional_chaining";
  const cases = [
    {
      name: "syntax",
      featureId: "object-object",
      key: optionalChaining,
      ignored: "user?.name;",
      kept: ["Object.fromEntries([]);", "javascript.builtins.Object.fromEntries"],
    },
    {
      name: "a Web API",
      featureId: "fetch",
      key: "api.Response.json_static",
      ignored: "Response.json({});",
      kept: ["Response.error();", "api.Response.error_static"],
    },
    {
      name: "a constructor of the same feature",
      featureId: "fetch",
      key: "api.Request.Request",
      ignored: 'new Request("/");',
      kept: ["new Response();", "api.Response.Response"],
    },
    {
      name: "a member that a mapped rule covers too",
      featureId: "proxy-reflect",
      key: "javascript.builtins.Proxy.revocable",
      ignored: "Proxy.revocable({}, {});",
      kept: ["new Proxy({}, {});", "javascript.builtins.Proxy.Proxy"],
    },
  ];

  async function reportsOf(code: string, available: number, ...ignoreFeatures: string[]) {
    const options = { includeWebApis: true, includeJsBuiltins: true, ignoreFeatures };
    return lintWithBaseline(code, available, {}, options);
  }

  it.each(cases)("ignore $name alone", async ({ featureId, key, ignored, kept }) => {
    const [other, otherKey] = kept;
    const available = Math.min(
      ...[key, otherKey].map((compatKey) => reportingPolicyForCompat(featureId, compatKey)),
    );
    const both = `${ignored} ${other}`;
    const [reportOfIgnored, ...reportOfOther] = await reportsOf(both, available);

    expect(reportOfIgnored).toContain(`Feature ID: ${featureId}.`);
    expect(reportOfOther).toHaveLength(1);
    await expect(reportsOf(both, available, key)).resolves.toEqual(reportOfOther);
    await expect(reportsOf(both, available, otherKey)).resolves.toEqual([reportOfIgnored]);
    await expect(reportsOf(both, available, featureId)).resolves.toEqual([]);
  });

  it("ignore one method of a typed value", async () => {
    const code = "declare const ids: Set<number>;\nids.union(ids);\nids.intersection(ids);";
    const linesWith = async (...ignoreFeatures: string[]) => {
      const available = reportingPolicyFor("set-methods");
      const messages = await lintTypedSource(code, {
        available,
        includeJsBuiltins: { preset: "auto" },
        ignoreFeatures,
      });
      return messages.map(({ line }) => line);
    };
    await expect(linesWith()).resolves.toEqual([2, 3]);
    await expect(linesWith("javascript.builtins.Set.union")).resolves.toEqual([3]);
  });

  it("are the ones that a report names", async () => {
    const available = reportingPolicyForCompat("object-object", optionalChaining);
    const [report] = await reportsOf("user?.name;", available);
    const named = /Compat key: (\S+)\. Feature ID: (\S+)\.$/.exec(report)?.slice(1);
    expect(named).toEqual([optionalChaining, "object-object"]);
  });

  it("do not match a pattern, which reads feature IDs", async () => {
    const available = reportingPolicyForCompat("object-object", optionalChaining);
    const code = "user?.name;";
    await expect(reportsOf(code, available, "/optional_chaining/")).resolves.toHaveLength(1);
    await expect(reportsOf(code, available, "/^object-/")).resolves.toEqual([]);
  });
});
