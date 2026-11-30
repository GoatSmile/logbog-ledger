import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Unit and database tests. Database tests run against an in-memory PGlite with
// the real migrations applied, so RLS is exercised exactly as in production.
// No network, no Next.js runtime.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "ops/**/*.test.ts"],
    testTimeout: 30_000,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
