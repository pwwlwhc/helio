import { defineConfig, mergeConfig } from "vitest/config";
import config from "./vitest.config.mjs";

export default mergeConfig(config, defineConfig({
  test: { include: ["scripts/assistant-benchmark.ts"], testTimeout: 240_000 },
}));
