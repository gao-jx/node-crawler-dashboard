const LEVEL_WEIGHT = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
};

function safeSerialize(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createLogger(level = "info") {
  const normalizedLevel = LEVEL_WEIGHT[level] === undefined ? "info" : level;
  const threshold = LEVEL_WEIGHT[normalizedLevel];

  function writeLog(logLevel, message, meta) {
    if (LEVEL_WEIGHT[logLevel] > threshold) {
      return;
    }

    const ts = new Date().toISOString();
    const suffix = meta === undefined ? "" : ` ${safeSerialize(meta)}`;
    const line = `[${ts}] [${logLevel.toUpperCase()}] ${message}${suffix}`;

    if (logLevel === "error") {
      console.error(line);
      return;
    }

    if (logLevel === "warn") {
      console.warn(line);
      return;
    }

    console.log(line);
  }

  return {
    error(message, meta) {
      writeLog("error", message, meta);
    },
    warn(message, meta) {
      writeLog("warn", message, meta);
    },
    info(message, meta) {
      writeLog("info", message, meta);
    },
    debug(message, meta) {
      writeLog("debug", message, meta);
    }
  };
}
