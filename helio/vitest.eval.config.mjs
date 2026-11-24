import { defineConfig, mergeConfig } from "vitest/config";
import config from "./vitest.config.mjs";

export default mergeConfig(config, defineConfig({
  test: { include: ["scripts/*.eval.ts"], testTimeout: 1_200_000 },
}));
