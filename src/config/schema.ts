export type TimeInForce = "IOC" | "FOK";
export type OrderSubmitMode = "batch" | "single";
export type CleanupMode = "unwind" | "chase";
export type SigningBackend = "sdk" | "raw";
export type DashboardAuthMode = "off" | "basic";

export interface Config {
  clobRestUrl: string;
  dataApiUrl: string;
  gammaApiUrl: string;
  clobWsUrl: string;
  rtdsWsUrl: string;
  autoScan: boolean;
  marketId: string;
  tokenIdYes: string;
  tokenIdNo: string;
  polymarketApiKey?: string;
  polymarketPrivateKey?: string;
  polymarketPassphrase?: string;
  signingBackend: SigningBackend;
  dryRun: boolean;
  paperMode: boolean;
  understandLiveTrading: boolean;
  lotSizeShares: number;
  edgeBps: number;
  profitBufferUsdc: number;
  timeInForce: TimeInForce;
  orderSubmitMode: OrderSubmitMode;
  cleanupMode: CleanupMode;
  cleanupTimeoutMs: number;
  unwindMaxLossUsdc: number;
  mergeThresholdShares: number;
  maxUsdcExposure: number;
  maxSharesPerOrder: number;
  maxOrdersPerMin: number;
  maxSlippageBps: number;
  skewMin: number;
  skewMax: number;
  killSwitchFile: string;
  dashboardBind: string;
  dashboardPort: number;
  dashboardAuthMode: DashboardAuthMode;
  dashboardBasicUser?: string;
  dashboardBasicPass?: string;
  dashboardAdminAddress?: string;
}

export interface ConfigIssue {
  key: string;
  message: string;
}

export class ConfigValidationError extends Error {
  issues: ConfigIssue[];

  constructor(issues: ConfigIssue[]) {
    super(formatIssues(issues));
    this.issues = issues;
  }
}

export type EnvSource = Record<string, string | undefined>;

export function parseConfig(env: EnvSource): Config {
  const issues: ConfigIssue[] = [];

  const clobRestUrl = requireUrl(env, "CLOB_REST_URL", issues);
  const dataApiUrl = requireUrl(env, "DATA_API_URL", issues);
  const gammaApiUrl = requireString(env, "GAMMA_API_URL", issues, "https://gamma-api.polymarket.com");
  const clobWsUrl = requireUrl(env, "CLOB_WS_URL", issues, "ws");
  const rtdsWsUrl = requireUrl(env, "RTDS_WS_URL", issues, "ws");

  // Allow AUTO for market scanning mode
  const rawMarketId = optionalString(env, "MARKET_ID") ?? "AUTO";
  const autoScan = rawMarketId.toUpperCase() === "AUTO";
  const marketId = autoScan ? "" : rawMarketId;
  const tokenIdYes = autoScan ? "" : requireString(env, "TOKEN_ID_YES", issues);
  const tokenIdNo = autoScan ? "" : requireString(env, "TOKEN_ID_NO", issues);

  const polymarketApiKey = optionalString(env, "POLYMARKET_API_KEY");
  const polymarketPrivateKey = optionalString(env, "POLYMARKET_PRIVATE_KEY");
  const polymarketPassphrase = optionalString(env, "POLYMARKET_PASSPHRASE");
  const signingBackend = parseEnum(env, "SIGNING_BACKEND", ["sdk", "raw"], "sdk", issues);

  const dryRun = parseBoolean(env, "DRY_RUN", true, issues);
  const paperMode = parseBoolean(env, "PAPER_MODE", false, issues);
  const understandLiveTrading = parseBoolean(env, "I_UNDERSTAND_LIVE_TRADING", false, issues);

  if (dryRun && paperMode) {
    issues.push({
      key: "DRY_RUN",
      message: "DRY_RUN and PAPER_MODE cannot both be true.",
    });
  }

  if (!dryRun && !paperMode && !understandLiveTrading) {
    issues.push({
      key: "I_UNDERSTAND_LIVE_TRADING",
      message: "Must be true to allow live trading.",
    });
  }

  if (!dryRun && (polymarketApiKey === undefined || polymarketPrivateKey === undefined)) {
    issues.push({
      key: "POLYMARKET_API_KEY",
      message: "API key and private key are required for non-dry-run modes.",
    });
  }

  const lotSizeShares = parseNumber(env, "LOT_SIZE_SHARES", 5, { min: 1 }, issues);
  const edgeBps = parseNumber(env, "EDGE_BPS", 100, { min: 0 }, issues);
  const profitBufferUsdc = parseNumber(env, "PROFIT_BUFFER_USDC", 1.0, { min: 0 }, issues);
  const timeInForce = parseEnum(env, "TIME_IN_FORCE", ["IOC", "FOK"], "IOC", issues);
  const orderSubmitMode = parseEnum(env, "ORDER_SUBMIT_MODE", ["batch", "single"], "batch", issues);

  const cleanupMode = parseEnum(env, "CLEANUP_MODE", ["unwind", "chase"], "unwind", issues);
  const cleanupTimeoutMs = parseNumber(env, "CLEANUP_TIMEOUT_MS", 1500, { min: 1 }, issues);
  const unwindMaxLossUsdc = parseNumber(env, "UNWIND_MAX_LOSS_USDC", 10, { min: 0 }, issues);

  const mergeThresholdShares = parseNumber(env, "MERGE_THRESHOLD_SHARES", 10, { min: 1 }, issues);

  const maxUsdcExposure = parseNumber(env, "MAX_USDC_EXPOSURE", 5000, { min: 0 }, issues);
  const maxSharesPerOrder = parseNumber(env, "MAX_SHARES_PER_ORDER", 50, { min: 1 }, issues);
  const maxOrdersPerMin = parseNumber(env, "MAX_ORDERS_PER_MIN", 30, { min: 1 }, issues);
  const maxSlippageBps = parseNumber(env, "MAX_SLIPPAGE_BPS", 25, { min: 0 }, issues);

  const skewMin = parseNumber(env, "SKEW_MIN", 0.5, { min: 0 }, issues);
  const skewMax = parseNumber(env, "SKEW_MAX", 2.0, { min: 0 }, issues);
  if (Number.isFinite(skewMin) && Number.isFinite(skewMax) && skewMax < skewMin) {
    issues.push({
      key: "SKEW_MAX",
      message: "SKEW_MAX must be greater than or equal to SKEW_MIN.",
    });
  }

  const killSwitchFile = requireString(env, "KILL_SWITCH_FILE", issues, "/tmp/polymarket-bot.kill");

  const dashboardBind = requireString(env, "DASHBOARD_BIND", issues, "127.0.0.1");
  const dashboardPort = parseNumber(env, "DASHBOARD_PORT", 8787, { min: 1, max: 65535 }, issues);
  const dashboardAuthMode = parseEnum(env, "DASHBOARD_AUTH_MODE", ["off", "basic"], "off", issues);
  const dashboardBasicUser = optionalString(env, "DASHBOARD_BASIC_USER");
  const dashboardBasicPass = optionalString(env, "DASHBOARD_BASIC_PASS");
  const dashboardAdminAddress = optionalString(env, "DASHBOARD_ADMIN_ADDRESS");

  if (dashboardAdminAddress && !isHexAddress(dashboardAdminAddress)) {
    issues.push({
      key: "DASHBOARD_ADMIN_ADDRESS",
      message: "Must be a valid 0x-prefixed hex address.",
    });
  }

  if (dashboardAuthMode === "basic") {
    if (!dashboardBasicUser || !dashboardBasicPass) {
      issues.push({
        key: "DASHBOARD_BASIC_USER",
        message: "Basic auth requires DASHBOARD_BASIC_USER and DASHBOARD_BASIC_PASS.",
      });
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError(issues);
  }

  return {
    clobRestUrl,
    dataApiUrl,
    gammaApiUrl,
    clobWsUrl,
    rtdsWsUrl,
    autoScan,
    marketId,
    tokenIdYes,
    tokenIdNo,
    polymarketApiKey,
    polymarketPrivateKey,
    polymarketPassphrase,
    signingBackend,
    dryRun,
    paperMode,
    understandLiveTrading,
    lotSizeShares,
    edgeBps,
    profitBufferUsdc,
    timeInForce,
    orderSubmitMode,
    cleanupMode,
    cleanupTimeoutMs,
    unwindMaxLossUsdc,
    mergeThresholdShares,
    maxUsdcExposure,
    maxSharesPerOrder,
    maxOrdersPerMin,
    maxSlippageBps,
    skewMin,
    skewMax,
    killSwitchFile,
    dashboardBind,
    dashboardPort,
    dashboardAuthMode,
    dashboardBasicUser,
    dashboardBasicPass,
    dashboardAdminAddress,
  };
}

function requireString(
  env: EnvSource,
  key: string,
  issues: ConfigIssue[],
  fallback?: string,
): string {
  const value = env[key];
  if (value === undefined || value.trim() === "") {
    if (fallback !== undefined) {
      return fallback;
    }
    issues.push({ key, message: "Required value is missing." });
    return "";
  }
  return value.trim();
}

function optionalString(env: EnvSource, key: string): string | undefined {
  const value = env[key];
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseEnum<T extends string>(
  env: EnvSource,
  key: string,
  allowed: readonly T[],
  fallback: T,
  issues: ConfigIssue[],
): T {
  const value = env[key];
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const trimmed = value.trim();
  if (allowed.includes(trimmed as T)) {
    return trimmed as T;
  }
  issues.push({
    key,
    message: `Must be one of: ${allowed.join(", ")}.`,
  });
  return fallback;
}

function parseBoolean(
  env: EnvSource,
  key: string,
  fallback: boolean,
  issues: ConfigIssue[],
): boolean {
  const value = env[key];
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  issues.push({
    key,
    message: "Must be a boolean (true/false).",
  });
  return fallback;
}

function parseNumber(
  env: EnvSource,
  key: string,
  fallback: number,
  constraints: { min?: number; max?: number },
  issues: ConfigIssue[],
): number {
  const value = env[key];
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    issues.push({ key, message: "Must be a number." });
    return fallback;
  }
  if (constraints.min !== undefined && parsed < constraints.min) {
    issues.push({ key, message: `Must be >= ${constraints.min}.` });
  }
  if (constraints.max !== undefined && parsed > constraints.max) {
    issues.push({ key, message: `Must be <= ${constraints.max}.` });
  }
  return parsed;
}

function requireUrl(
  env: EnvSource,
  key: string,
  issues: ConfigIssue[],
  scheme?: "http" | "ws",
): string {
  const value = requireString(env, key, issues);
  if (value === "") {
    return value;
  }
  const normalized = value.toLowerCase();
  if (scheme === "http" && !normalized.startsWith("http")) {
    issues.push({ key, message: "Must start with http or https." });
  }
  if (scheme === "ws" && !normalized.startsWith("ws")) {
    issues.push({ key, message: "Must start with ws or wss." });
  }
  return value;
}

function isHexAddress(value: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

function formatIssues(issues: ConfigIssue[]): string {
  return issues
    .map((issue) => `${issue.key}: ${issue.message}`)
    .join("\n");
}
