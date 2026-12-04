import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
    reporters: ["verbose"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // Generated command/mapping data only; all hand-written code is measured.
      exclude: ["src/eiscp-commands.ts", "src/eiscp-mappings.ts"],
      reporter: ["text-summary", "lcov"],
      // CI fails when coverage drops below these (about one point under the level reached; raise them as it grows).
      thresholds: { statements: 89, branches: 82, functions: 87, lines: 90 }
    },
  },
});
