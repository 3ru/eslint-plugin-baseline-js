import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // A limit ends a wait, such as one for a stuck child process. Vitest cannot interrupt
    // synchronous code, so these values only have to be longer than any test on a busy machine.
    testTimeout: 300_000,
    hookTimeout: 300_000,
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.*/**",
      "**/docs/website/**",
      "**/conformance/**",
    ],
  },
});
