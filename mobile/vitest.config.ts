import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@shared": path.resolve(__dirname, "../web/src") } },
  test: { include: ["src/**/*.test.ts"] },
});
