import { stat, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");

function toAbsolutePath(inputPath) {
  return resolve(PROJECT_ROOT, inputPath);
}

function safeParseJson(line, lineNumber, errors) {
  try {
    return JSON.parse(line);
  } catch (error) {
    errors.push({
      lineNumber,
      error: error?.message || String(error)
    });
    return null;
  }
}

function normalizeRecord(raw, index) {
  return {
    id: `${raw.fetchedAt || "unknown"}#${index}`,
    url: raw.url || "",
    fetchedAt: raw.fetchedAt || "",
    result: raw.result || "unknown",
    statusCode: raw.statusCode ?? null,
    attempts: raw.attempts ?? null,
    title: raw.title || "",
    h1: raw.h1 || "",
    description: raw.description || "",
    contentType: raw.contentType || "",
    textSnippet: raw.textSnippet || "",
    outgoingLinks: raw.outgoingLinks ?? 0,
    enqueuedLinks: raw.enqueuedLinks ?? 0,
    error: raw.error || ""
  };
}

export class CrawlDataStore {
  constructor({
    dataFile = "./data/pages.ndjson",
    pollIntervalMs = 1500
  } = {}) {
    this.dataFile = toAbsolutePath(dataFile);
    this.pollIntervalMs = pollIntervalMs;
    this.items = [];
    this.lastLoadedAt = null;
    this.revision = 0;
    this.invalidLines = [];
    this.lastMtimeMs = null;
    this.timer = null;
    this.listeners = new Set();
  }

  getSnapshot() {
    return {
      revision: this.revision,
      dataFile: this.dataFile,
      total: this.items.length,
      lastLoadedAt: this.lastLoadedAt,
      invalidLines: this.invalidLines.length,
      items: this.items
    };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  notify(payload) {
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch {
        // noop: a single broken listener should not break the store
      }
    }
  }

  async init() {
    await this.reloadIfChanged(true);
    this.startPolling();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  startPolling() {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(async () => {
      try {
        await this.reloadIfChanged(false);
      } catch {
        // swallow polling errors; next poll can recover
      }
    }, this.pollIntervalMs);

    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  async reloadIfChanged(force) {
    let nextMtime = null;
    try {
      const info = await stat(this.dataFile);
      nextMtime = Number(info.mtimeMs) || 0;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    }

    const changed = force || this.lastMtimeMs !== nextMtime;
    if (!changed) {
      return false;
    }

    this.lastMtimeMs = nextMtime;
    await this.reload();
    return true;
  }

  async reload() {
    let rawText = "";
    try {
      rawText = await readFile(this.dataFile, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
      rawText = "";
    }

    const invalidLines = [];
    const records = [];
    const lines = rawText.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) {
        continue;
      }

      const parsed = safeParseJson(line, i + 1, invalidLines);
      if (!parsed) {
        continue;
      }
      records.push(normalizeRecord(parsed, records.length));
    }

    records.sort((a, b) => {
      if (!a.fetchedAt && !b.fetchedAt) {
        return 0;
      }
      if (!a.fetchedAt) {
        return 1;
      }
      if (!b.fetchedAt) {
        return -1;
      }
      return b.fetchedAt.localeCompare(a.fetchedAt);
    });

    this.items = records;
    this.invalidLines = invalidLines;
    this.lastLoadedAt = new Date().toISOString();
    this.revision += 1;

    this.notify({
      type: "pages_updated",
      revision: this.revision,
      total: this.items.length,
      lastLoadedAt: this.lastLoadedAt
    });
  }
}
