export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface Logger {
  level: LogLevel;
  child(fields: LogFields): Logger;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

interface LoggerOptions {
  level?: LogLevel;
  fields?: LogFields;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const baseFields = {
    app: "polymarket-bot",
    ...options.fields,
  };
  const level = options.level ?? "info";

  function log(levelName: LogLevel, message: string, fields?: LogFields) {
    if (LEVEL_PRIORITY[levelName] < LEVEL_PRIORITY[level]) {
      return;
    }
    const mergedFields = {
      ...baseFields,
      ...normalizeFields(fields),
    };
    const payload = {
      ts: new Date().toISOString(),
      level: levelName,
      msg: message,
      ...mergedFields,
    };
    const line = JSON.stringify(payload);
    const stream = levelName === "error" || levelName === "warn" ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  }

  return {
    level,
    child(childFields: LogFields) {
      return createLogger({ level, fields: { ...baseFields, ...childFields } });
    },
    debug(message: string, fields?: LogFields) {
      log("debug", message, fields);
    },
    info(message: string, fields?: LogFields) {
      log("info", message, fields);
    },
    warn(message: string, fields?: LogFields) {
      log("warn", message, fields);
    },
    error(message: string, fields?: LogFields) {
      log("error", message, fields);
    },
  };
}

function normalizeFields(fields?: LogFields): LogFields {
  if (!fields) {
    return {};
  }
  const normalized: LogFields = { ...fields };
  const maybeErr = fields.err;
  if (maybeErr instanceof Error) {
    normalized.err_name = maybeErr.name;
    normalized.err_message = maybeErr.message;
    normalized.err_stack = maybeErr.stack;
    delete normalized.err;
  }
  return normalized;
}
