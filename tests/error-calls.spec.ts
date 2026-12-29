import { describe, expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";
import {
  compatYearPolicyMessage,
  reportingPolicyFor,
  reportingPolicyForCompat,
  yearPolicyMessage,
} from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const feature = "error-cause";
const key = "javascript.builtins.Error.Error.options_cause_parameter";
const available = reportingPolicyForCompat(feature, key);
const safe = { preset: "safe", only: [feature] };
const options = { includeJsBuiltins: safe };
const args = '"bad", { cause: err }';

function lint(code: string, rules: Record<string, unknown> = options) {
  return lintWithBaseline(code, available, { sourceType: "module" }, rules);
}

function message(name: string, prefix = "") {
  const before = name === "AggregateError" ? "..., ..." : "...";
  return compatYearPolicyMessage(
    feature,
    key,
    available,
    `${prefix}${name}(${before}, { cause: ... })`,
  );
}

describe("[error-cause] error constructors", () => {
  it.each([false, safe])(
    "checks the options position after bind with includeJsBuiltins=%j",
    async (includeJsBuiltins) => {
      const config = { includeJsBuiltins };
      const construct = `new Error(${args});`;
      const expected = await lint(construct, config);
      expect(expected).toHaveLength(1);
      for (const source of [
        "Error.bind(null)",
        "Error.bind().bind(null)",
        "TypeError.bind(null)",
        "Reflect.apply(Function.prototype.bind, Error, [null])",
        "flag ? Error : Error.bind(null, 'prefix')",
        "flag ? Error.bind(null, 'prefix') : TypeError",
      ]) {
        expect(await lint(`window.Error = ${source}; ${construct}`, config), source).toEqual(
          expected,
        );
      }
      for (const source of [
        "Error.bind(null, 'prefix')",
        "Error.bind(null, 'prefix').bind(null)",
        "Error.bind(null).bind(null, 'prefix')",
        "Reflect.apply(Function.prototype.bind, Error, [null, 'prefix'])",
        "new Proxy(Error.bind(null, 'prefix'), { construct: Reflect.construct })",
      ]) {
        expect(await lint(`window.Error = ${source}; ${construct}`, config), source).toEqual([]);
      }
    },
  );

  it("checks the cause key on calls and constructions even when its value is undefined", async () => {
    const code =
      'const key = "cause"; Error("a", { [key]: undefined }); new TypeError("b", { [key]: err });';
    expect(await lint(code)).toEqual([message("Error"), message("TypeError", "new ")]);
  });

  it.each([
    "Error",
    "EvalError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "TypeError",
    "URIError",
    "AggregateError",
  ])("reports the option once per invocation of %s", async (name) => {
    const call = `${name}(${name === "AggregateError" ? "[], " : ""}${args});`;
    const code = `${call} new ${call}`;
    expect(await lint(code)).toEqual([message(name), message(name, "new ")]);
    expect(await lintWithBaseline(code, available + 1, {}, options)).toEqual([]);
    for (const ignoreFeatures of [[feature], [key]])
      expect(await lint(code, { ...options, ignoreFeatures })).toEqual([]);
  });

  it("keeps separate reports for nested causes", async () => {
    expect(await lint(`Error("outer", { cause: new TypeError(${args}) });`)).toEqual([
      message("Error"),
      message("TypeError", "new "),
    ]);
  });

  it("checks the argument position and the presence of cause, including undefined", async () => {
    expect(await lint('RangeError(...["msg"], { ...{ cause: undefined } });')).toEqual([
      message("RangeError"),
    ]);
    for (const code of [
      `AggregateError(${args});`,
      `Error([], ${args});`,
      `SuppressedError(${args});`,
      `OtherError(${args});`,
      `app.Error(${args});`,
      `function fail(TypeError) { TypeError(${args}); new TypeError(${args}); }`,
      'Error("msg", options);',
      "URIError(...messages, { cause: err });",
    ])
      expect(await lint(code), code).toEqual([]);
  });

  it("uses the constructor at the time of the read", async () => {
    const code = `const { TypeError: make } = globalThis; window.TypeError = shim;
      make?.(${args}); new make(${args}); TypeError(${args}); new TypeError(${args});`;
    expect(await lint(code)).toEqual([message("TypeError"), message("TypeError", "new ")]);
    expect(await lint(`if (mock) self.Error = shim; Error(${args});`)).toEqual([message("Error")]);
  });

  it.each([false, safe])(
    "checks delegated constructors with includeJsBuiltins=%j",
    async (includeJsBuiltins) => {
      for (const code of [
        `window.Error = shim; new Error(${args});`,
        `self.TypeError = shim; new TypeError(${args});`,
        `globalThis.Error = shim; const E = Error; new E(${args});`,
        `window.Error = shim; let E = Error; new E(${args});`,
        `Object.assign(globalThis, { RangeError: shim }); new RangeError(${args});`,
        `delete self.AggregateError; new AggregateError([], ${args});`,
        `window.TypeError = shim; class Fail extends TypeError { constructor() { super(${args}); } }`,
      ])
        expect(await lint(code, { includeJsBuiltins }), code).toEqual([]);
      const derived = `class Fail extends TypeError { constructor() { super(${args}); } }`;
      expect(await lint(derived, { includeJsBuiltins })).toEqual([
        yearPolicyMessage(feature, available),
      ]);
      const retained = `Object.defineProperty(globalThis, "Error", { writable: false });
        Reflect.set(self, "Error", shim); new Error(${args});`;
      expect(await lint(retained, { includeJsBuiltins })).toEqual([
        includeJsBuiltins ? message("Error", "new ") : yearPolicyMessage(feature, available),
      ]);
    },
  );

  it("keeps the delegate when additional checks are disabled or filtered out", async () => {
    const code = `const E = Error; window.Error = shim; E(${args}); new E(${args});`;
    for (const includeJsBuiltins of [false, { only: ["promise-any"] }])
      expect(await lint(code, { includeJsBuiltins })).toEqual([
        yearPolicyMessage(feature, available),
      ]);
  });

  it.each([false, { ...safe, useTypes: "off" }, { ...safe, useTypes: "auto" }])(
    "keeps the cause position of a different native error with includeJsBuiltins=%j",
    async (includeJsBuiltins) => {
      const config = { includeJsBuiltins };
      const report = yearPolicyMessage(feature, available);
      const swapped = `window.Error = TypeError;
        class Fail extends Error { constructor() { super(${args}); } }
        const E = Error; self.Error = shim;
        new E(${args}); E(${args}); new Error(${args});`;
      expect(await lint(swapped, config)).toEqual(
        includeJsBuiltins ? [report, message("Error", "new "), message("Error")] : [report, report],
      );
      const saved = `const native = RangeError; self.RangeError = shim;
        Reflect.set(globalThis, "SyntaxError", native); new SyntaxError(${args});`;
      expect(await lint(saved, config)).toEqual([
        includeJsBuiltins ? message("SyntaxError", "new ") : report,
      ]);
      for (const code of [
        `window.Error = AggregateError; new Error(${args});`,
        `window.AggregateError = Error; new AggregateError([], ${args});`,
        `window.Error = SuppressedError; new Error(${args});`,
        `const TypeError = class {}; window.Error = TypeError; new Error(${args});`,
        `self.TypeError = shim; window.Error = TypeError; new Error(${args});`,
        `window.Error = TypeError.bind(null, "prefix"); new Error(${args});`,
      ])
        expect(await lint(code, config), code).toEqual([]);
    },
  );

  it.each([false, safe])(
    "reports each delegated construction once with includeJsBuiltins=%j",
    async (includeJsBuiltins) => {
      const code = `var E; if (ok) E = Error; else E = TypeError;
        new E(${args}); new E("bad", { ["cau" + "se"]: err });`;
      const report = yearPolicyMessage(feature, available);
      const config = { includeJsBuiltins };
      expect(await lint(code, config)).toEqual([report, report]);
      expect(await lint(code, { ...config, ignoreNodeTypes: ["NewExpression"] })).toEqual([]);
      expect(await lint(code, { ...config, ignoreFeatures: [key] })).toEqual([]);
      const ignoreFeatures = ["javascript.builtins.Error.cause", "/options_cause_parameter/"];
      expect(await lint(code, { ...config, ignoreFeatures })).toEqual([report, report]);
    },
  );

  it.each([false, safe])(
    "keeps a constructor forwarded by Reflect.construct with includeJsBuiltins=%j",
    async (includeJsBuiltins) => {
      const config = { includeJsBuiltins };
      const expected = includeJsBuiltins
        ? message("Error", "new ")
        : yearPolicyMessage(feature, available);
      for (const setup of [
        "globalThis.Error = new Proxy(Error, { construct: Reflect.construct });",
        "const pass = Reflect.construct; globalThis.Error = new Proxy(Error, { construct: pass });",
        "const h = Object.freeze({ construct: Reflect.construct }); globalThis.Error = new Proxy(Error, h);",
      ]) {
        const code = `${setup} const E = Error; window.Error = shim; new E(${args}); new Error(${args});`;
        expect(await lint(code, config), code).toEqual([expected]);
      }
      for (const setup of [
        "const Reflect = { construct: shim }; globalThis.Error = new Proxy(Error, { construct: Reflect.construct });",
        "Reflect.construct = shim; globalThis.Error = new Proxy(Error, { construct: Reflect.construct });",
        "const h = { construct: Reflect.construct }; globalThis.Error = new Proxy(Error, h); h.construct = shim;",
        "globalThis.Error = new Proxy(Error, { get construct() { return shim; } });",
        "globalThis.Error = new Proxy(shim, { construct: Reflect.construct });",
        "globalThis.Error = new Proxy(AggregateError, { construct: Reflect.construct });",
      ])
        expect(await lint(`${setup} new Error(${args});`, config), setup).toEqual([]);
    },
  );

  it("reports only the saved constructor behind TypeScript syntax", async () => {
    const code = [
      "const E = TypeError;",
      "declare const shim: TypeErrorConstructor;",
      "globalThis.TypeError = shim;",
      '(E as TypeErrorConstructor)("bad", { cause: 1 } as ErrorOptions);',
      'TypeError("bad", { cause: 1 });',
      'new TypeError("bad", { cause: 1 });',
    ].join("\n");
    const reports = await lintTypedSource(code, {
      available,
      includeJsBuiltins: { preset: "type-aware", only: [feature] },
    });
    expect(reports).toMatchObject([
      { line: 4, column: 2, endColumn: 3, message: message("TypeError") },
    ]);
  });
});

it.each([
  ["promise-any", "AggregateError", "[]"],
  ["explicit-resource-management", "SuppressedError", "err, prior"],
])("reports the %s constructor with and without new", async (featureId, name, params) => {
  const constructorKey = `javascript.builtins.${name}.${name}`;
  const target = reportingPolicyForCompat(featureId, constructorKey);
  const expected = compatYearPolicyMessage(featureId, constructorKey, target, `'${name}'`);
  const config = { includeJsBuiltins: { preset: "safe", only: [featureId] } };
  const code = `const E = ${name}; E(${params}); new E(${params});`;
  expect(await lintWithBaseline(code, target, {}, config)).toEqual([expected, expected]);
});

it("keeps the independent checks for AggregateError and its cause", async () => {
  const target = reportingPolicyFor("promise-any", feature);
  const reports = await lintWithBaseline(
    `AggregateError([], ${args});`,
    target,
    {},
    {
      includeJsBuiltins: { preset: "safe", only: ["promise-any", feature] },
    },
  );
  expect(reports).toHaveLength(2);
  expect(reports).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/Feature ID: promise-any\.$/),
      expect.stringMatching(/Feature ID: error-cause\.$/),
    ]),
  );
});

describe("[error-cause] super calls", () => {
  const report = yearPolicyMessage(feature, available);
  const body = `{ constructor() { super(${args}); } }`;

  it("checks each call against the saved base and the correct argument index", async () => {
    const code = `const Base = AggregateError; self.AggregateError = shim;
      const Fail = class extends Base {
        constructor() {
          if (one) super([], ${args});
          else if (two) super(...[[], ${args}]);
          else super(${args});
        }
      };`;
    expect(await lint(code)).toEqual([report, report]);
    expect(await lint(code, { includeJsBuiltins: false })).toEqual([]);
    expect(await lint(code, { ...options, ignoreFeatures: [key] })).toEqual([]);
  });

  it("keeps each conditional call and uses the nearest enclosing class", async () => {
    const code = `class Fail extends Error {
      constructor() {
        class Other extends Custom ${body}
        if (ok) super(${args}); else super(${args});
      }
    }`;
    expect(await lint(code)).toEqual([report, report]);
    expect(await lint(code, { ...options, ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
    expect(await lint(code, { ...options, ignoreFeatures: [key] })).toEqual([]);
  });

  it("uses the outer constructor when a nested class evaluates a computed key", async () => {
    const nested = (outer: string, inner: string) => `
      const Base = TypeError;
      class Fail extends ${outer} {
        constructor() {
          class Nested extends ${inner} { [super(${args})]() {} }
        }
      }`;
    expect(await lint(nested("Custom", "Base"))).toEqual([]);
    expect(await lint(nested("Base", "Custom"))).toEqual([report]);
    for (const includeJsBuiltins of [false, safe]) {
      const config = { includeJsBuiltins };
      expect(await lint(nested("Custom", "Error"), config)).toEqual([]);
      expect(await lint(nested("AggregateError", "Error"), config)).toEqual([]);
      expect(await lint(nested("Error", "TypeError"), config)).toEqual([report]);
    }
  });

  it("skips local, replaced, reassigned and indirect bases", async () => {
    for (const code of [
      `function create(Error) { return class extends Error ${body}; }`,
      `window.TypeError = shim; const Base = TypeError; class Fail extends Base ${body}`,
      `let Base = Error; Base = Custom; class Fail extends Base ${body}`,
      `class Base extends Error { constructor() { super("fixed"); } } class Fail extends Base ${body}`,
      `class Other extends lib.TypeError ${body}`,
      `class Other extends SuppressedError ${body}`,
    ])
      expect(await lint(code), code).toEqual([]);
  });

  it("keeps the range of the whole super call through a TypeScript alias", async () => {
    const call = 'super("bad", { cause: 1 } as ErrorOptions)';
    const code = `const Base = window.RangeError; class Fail extends Base { constructor() { ${call}; } }`;
    const reports = await lintTypedSource(code, {
      available,
      includeJsBuiltins: { preset: "type-aware", only: [feature] },
    });
    const column = code.indexOf(call) + 1;
    expect(reports).toMatchObject([{ column, endColumn: column + call.length, message: report }]);
  });
});
