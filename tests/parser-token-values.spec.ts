import parser, { type ParserOptions } from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import { reportingPolicyForCompat } from "./utils/policy";

const use = "fetch('/', { priority: 'high' });";
const available = reportingPolicyForCompat(
  "fetch-priority",
  "api.fetch.options_parameter.priority",
);

function lint(code: string, languageParser = parser) {
  const messages = new Linter().verify(code, {
    languageOptions: { parser: languageParser },
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        {
          available,
          includeWebApis: { preset: "safe", only: ["fetch-priority"] },
          includeJsBuiltins: false,
        },
      ],
    },
  } as Linter.Config);
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  return messages.map(({ message }) => message);
}

describe("parser token values", () => {
  it("accepts null values for invalid escapes in a tagged template", () => {
    let count = 0;
    const native = lint(use);
    expect(native).toHaveLength(1);
    expect(native[0]).toMatch(/Feature ID: fetch-priority\.$/);
    const result = lint(`tag\`\\xg\${'part'}\\xg\`; ${use}`, {
      ...parser,
      parseForESLint(code: string, options: ParserOptions) {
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
