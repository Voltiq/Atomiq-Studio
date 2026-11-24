import { defineConfig } from "vitest/config";

// Integration tests: the interface's SQL (schema diff, data compare, the table designer) run against
// real servers through the test bridge. `npm run test:integration`; see src/integration/servers.ts
// for the variables that name the servers.
export default defineConfig({
  test: {
    include: ["src/integration/**/*.it.ts"],
    setupFiles: ["src/integration/setup.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // The suites share server databases, so they run one at a time.
    fileParallelism: false,
  },
});
