import { describe, expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";

describe("option schema", () => {
  it.each([
    { available: "wide" },
    { baseline: "2018" },
    { target: 2018 },
    { includeWebApis: { useTypes: "required" } },
    { includeJsBuiltins: { presets: "auto" } },
    { ignoreFeatures: "bigint" },
  ])("rejects %j", async (options) => {
    await expect(lintWithBaseline("const value = 1;", "widely", {}, options)).rejects.toThrow(
      'Key "baseline-js/use-baseline":',
    );
  });
});

describe("ignore pattern configuration errors", () => {
  it.each(["ignoreFeatures", "ignoreNodeTypes"])(
    "identifies the invalid pattern in %s",
    async (option) => {
      await expect(
        lintWithBaseline("const value = 1;", "widely", {}, { [option]: ["/[/"] }),
      ).rejects.toMatchObject({
        name: "SyntaxError",
        message: expect.stringContaining(`Invalid ${option} pattern "/[/".`),
      });
    },
  );

  it("keeps strings without slash delimiters as literal matches", async () => {
    await expect(
      lintWithBaseline(
        "const value = 1;",
        "widely",
        {},
        {
          ignoreFeatures: ["["],
          ignoreNodeTypes: ["["],
        },
      ),
    ).resolves.toEqual([]);
  });
});
