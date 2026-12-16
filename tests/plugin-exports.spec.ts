import parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src";

describe("plugin exports", () => {
  it.each(["baseline", "recommended-ts"] as const)(
    "applies the %s preset to all TypeScript module extensions",
    async (preset) => {
      const config = plugin.configs[preset]({ available: 2019 });
      const eslint = new ESLint({
        overrideConfigFile: true,
        overrideConfig: [
          { plugins: { "baseline-js": { rules: plugin.rules } }, languageOptions: { parser } },
          ...[config].flat(),
        ],
      });
      for (const extension of ["ts", "tsx", "mts", "cts"]) {
        const [result] = await eslint.lintText("const value: bigint = 1n;", {
          filePath: `sample.${extension}`,
        });
        expect(
          result.messages.map(({ ruleId }) => ruleId),
          extension,
        ).toEqual(["baseline-js/use-baseline"]);
      }
    },
  );

  it("exposes documented configs", () => {
    expect(typeof plugin.configs.baseline).toBe("function");
    expect(typeof plugin.configs.recommended).toBe("function");
    expect(typeof plugin.configs["recommended-ts"]).toBe("function");
  });
});
