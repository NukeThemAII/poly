import "dotenv/config";
import { Config, ConfigValidationError, EnvSource, parseConfig } from "./schema";

let cachedConfig: Config | null = null;

export function getConfig(env: EnvSource = process.env): Config {
  if (cachedConfig) {
    return cachedConfig;
  }
  cachedConfig = parseConfig(env);
  return cachedConfig;
}

export function resetConfig(): void {
  cachedConfig = null;
}

export function isConfigValidationError(error: unknown): error is ConfigValidationError {
  return error instanceof ConfigValidationError;
}
