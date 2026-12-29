import parser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import { reportingPolicyForCompat } from "./utils/policy";

const use = "fetch('/', { priority: 'high' });";
const available = Math.min(
  reportingPolicyForCompat("fetch-priority", "api.fetch.options_parameter.priority"),
  reportingPolicyForCompat("scrollend", "api.Document.scrollend_event"),
  reportingPolicyForCompat("scrollend", "api.Element.scrollend_event"),
);

function lint(code: string, languageParser = parser) {
  const messages = new Linter().verify(code, {
    languageOptions: { parser: languageParser as Linter.Parser },
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        {
          available,
          includeWebApis: { preset: "safe", only: ["fetch-priority", "scrollend"] },
          includeJsBuiltins: false,
        },
      ],
    },
  });
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  return messages.map(({ message }) => message);
}

describe("parser token values", () => {
  it.each([
    [use, "fetch-priority"],
    ["document.addEventListener('scrollend', run);", "scrollend"],
    ["document.body.onscrollend = run;", "scrollend"],
    ["new Event('scroll' + 'end'); document.addEventListener('scrollend', run);", null],
  ] as const)("accepts a tagged template with invalid escapes before %s", (code, feature) => {
    let count = 0;
    const native = lint(code);
    if (feature) {
      expect(native).toHaveLength(1);
      expect(native[0]).toContain(`Feature ID: ${feature}.`);
    } else expect(native).toEqual([]);
    const result = lint(`tag\`\\xg\${'part'}\\xg\`; ${code}`, {
      ...parser,
      parseForESLint(code, options) {
        const parsed = parser.parseForESLint(code, options);
        // @babel/eslint-parser may expose the missing cooked value on these tokens.
        for (const token of parsed.ast.tokens ?? []) {
          if (token.type !== "Template") continue;
          Object.assign(token, { value: null });
          count++;
        }
        return parsed;
      },
    });
    expect(count).toBe(2);
    expect(result).toEqual(native);
  });

  it.each(["window.fe\\u0074ch", "fe\\u{74}ch"])(
    "follows an assignment to %s when the parser keeps the raw escape on the token",
    (name) => {
      const write = `${name} = shim;`;
      const native = lint(use);
      expect(native).toHaveLength(1);
      expect(lint(`${write} ${use}`)).toEqual([]);
      expect(lint(`${use} ${write}`)).toEqual(native);
      expect(lint(`if (mock) ${write} ${use}`)).toEqual(native);
      expect(lint(`{ const window = {}; let fetch; ${write} } ${use}`)).toEqual(native);
    },
  );
});
