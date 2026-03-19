import { isAbsolute, dirname, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { normalizeUrl } from "./utils.js";

const DEFAULTS = {
  maxPages: 100,
  concurrency: 5,
  requestDelayMs: 10_000,
  timeoutMs: 15000,
  maxRetries: 3,
  retryBaseDelayMs: 500,
  maxResponseBytes: 2_000_000,
  maxLinksPerPage: 200,
  maxQueueSize: 10_000,
  checkpointEvery: 10,
  respectRobotsTxt: true,
  includeQueryString: false,
  clearOutputOnStart: false,
  resume: true,
  logLevel: "info",
  userAgent: "MyCrawler/1.0 (+https://quotes.toscrape.com/)"
};

function toAbsolutePath(pathValue, configDir) {
  return isAbsolute(pathValue) ? pathValue : resolve(configDir, pathValue);
}

function toPositiveInteger(input, fieldName) {
  const value = Number(input);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer`);
  }
  return value;
}

function toBoolean(input, fieldName) {
  if (typeof input !== "boolean") {
    throw new Error(`${fieldName} must be a boolean`);
  }
  return input;
}

function normalizeSeeds(rawSeeds, includeQueryString) {
  if (!Array.isArray(rawSeeds) || rawSeeds.length === 0) {
    throw new Error("Config field 'seeds' must be a non-empty array");
  }

  const normalized = [];
  const seen = new Set();

  for (const seed of rawSeeds) {
    const normalizedSeed = normalizeUrl(seed, { includeQueryString });
    if (!normalizedSeed || seen.has(normalizedSeed)) {
      continue;
    }
    seen.add(normalizedSeed);
    normalized.push(normalizedSeed);
  }

  if (normalized.length === 0) {
    throw new Error("No valid seed URL found in 'seeds'");
  }

  return normalized;
}

function normalizeAllowedDomains(rawAllowedDomains, seeds) {
  if (Array.isArray(rawAllowedDomains) && rawAllowedDomains.length > 0) {
    return rawAllowedDomains
      .map((domain) => String(domain).toLowerCase().trim())
      .filter(Boolean);
  }

  return seeds.map((seed) => new URL(seed).hostname.toLowerCase());
}

export async function loadConfig(configPath, overrides = {}) {
  const absoluteConfigPath = resolve(configPath);
  const configDir = dirname(absoluteConfigPath);
  const rawConfig = await readFile(absoluteConfigPath, "utf8");
  const parsed = JSON.parse(rawConfig);
  const merged = { ...DEFAULTS, ...parsed, ...overrides };

  const normalized = {
    ...merged,
    maxPages: toPositiveInteger(merged.maxPages, "maxPages"),
    concurrency: toPositiveInteger(merged.concurrency, "concurrency"),
    requestDelayMs: toPositiveInteger(merged.requestDelayMs, "requestDelayMs"),
    timeoutMs: toPositiveInteger(merged.timeoutMs, "timeoutMs"),
    maxRetries: Number.isInteger(merged.maxRetries)
      ? Math.max(0, merged.maxRetries)
      : 3,
    retryBaseDelayMs: toPositiveInteger(
      merged.retryBaseDelayMs,
      "retryBaseDelayMs"
    ),
    maxResponseBytes: toPositiveInteger(
      merged.maxResponseBytes,
      "maxResponseBytes"
    ),
    maxLinksPerPage: toPositiveInteger(merged.maxLinksPerPage, "maxLinksPerPage"),
    maxQueueSize: toPositiveInteger(merged.maxQueueSize, "maxQueueSize"),
    checkpointEvery: toPositiveInteger(merged.checkpointEvery, "checkpointEvery"),
    respectRobotsTxt: toBoolean(merged.respectRobotsTxt, "respectRobotsTxt"),
    includeQueryString: toBoolean(merged.includeQueryString, "includeQueryString"),
    clearOutputOnStart: toBoolean(merged.clearOutputOnStart, "clearOutputOnStart"),
    resume: toBoolean(merged.resume, "resume"),
    logLevel: String(merged.logLevel || "info").toLowerCase(),
    userAgent: String(merged.userAgent || DEFAULTS.userAgent).trim()
  };

  normalized.seeds = normalizeSeeds(
    merged.seeds,
    normalized.includeQueryString
  );
  normalized.allowedDomains = normalizeAllowedDomains(
    merged.allowedDomains,
    normalized.seeds
  );

  normalized.outputFile = toAbsolutePath(
    merged.outputFile || "./data/pages.ndjson",
    configDir
  );
  normalized.stateFile = toAbsolutePath(
    merged.stateFile || "./data/state.json",
    configDir
  );

  if (!["error", "warn", "info", "debug"].includes(normalized.logLevel)) {
    normalized.logLevel = "info";
  }

  return normalized;
}
