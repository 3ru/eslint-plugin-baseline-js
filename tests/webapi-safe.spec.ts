import { describe, expect, it } from "vitest";
import { lintWithBaseline, reportingPolicyFor } from "./helpers";

describe("Web API safe argument patterns", () => {
  it.each([
    "new Worker('worker.js', { type: 'module' });",
    "new Worker(...['worker.js'], { type: 'module' });",
    "new Worker(...['worker.js', { type: 'module' }], { type: 'classic' });",
    "new Worker(...[], 'worker.js', { type: 'module' });",
  ])("checks constructor options without type services: %s", async (code) => {
    const messages = await lintWithBaseline(
      code,
      reportingPolicyFor("js-modules-workers"),
      {},
      { includeWebApis: { preset: "safe", only: ["js-modules-workers"] } },
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Feature ID: js-modules-workers.");
  });

  it.each([
    [
      "const key = 'Worker'; new globalThis[key](...['w.js', { type: 'classic' }], { type: 'module' });",
      "js-modules-workers",
    ],
    ["new Worker(...args, { type: 'module' });", "js-modules-workers"],
    ["new Worker(...[...args], { type: 'module' });", "js-modules-workers"],
    ["const options = { type: 'module' }; new Worker('worker.js', options);", "js-modules-workers"],
    [
      "const canvas = document.createElement('canvas'); canvas.getContext('2d', { alpha: true });",
      "canvas-2d-alpha",
    ],
    ["const options = { alpha: true }; canvas.getContext('2d', options);", "canvas-2d-alpha"],
  ])("skips usages that need receiver or option information: %s", async (code, featureId) => {
    expect(
      await lintWithBaseline(
        code,
        reportingPolicyFor(featureId),
        {},
        {
          includeWebApis: { preset: "safe", only: [featureId] },
        },
      ),
    ).toEqual([]);
  });
});
