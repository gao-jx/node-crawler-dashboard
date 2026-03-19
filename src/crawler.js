import { createWriteStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { once } from "node:events";
import { extractPageData } from "./extractor.js";
import { RobotsTxtManager } from "./robots.js";
import {
  ensureParentDir,
  fileExists,
  isAllowedDomain,
  isHtmlResponse,
  nowIso,
  readJsonFile,
  sleep,
  writeJsonAtomic
} from "./utils.js";

class GlobalRateLimiter {
  constructor() {
    this.nextAvailableAt = 0;
    this.lock = Promise.resolve();
  }

  async wait(delayMs) {
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      return;
    }

    let releaseLock;
    const previousLock = this.lock;
    this.lock = new Promise((resolve) => {
      releaseLock = resolve;
    });

    await previousLock;

    const now = Date.now();
    const waitMs = Math.max(0, this.nextAvailableAt - now);
    this.nextAvailableAt = Math.max(this.nextAvailableAt, now) + delayMs;
    releaseLock();

    if (waitMs > 0) {
      await sleep(waitMs);
    }
  }
}

function jitter(max = 250) {
  return Math.floor(Math.random() * max);
}

export class Crawler {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;

    this.queue = [];
    this.seen = new Set();
    this.visited = new Set();
    this.failed = [];

    this.inFlightCount = 0;
    this.stopRequested = false;
    this.processedSinceCheckpoint = 0;
    this.saveChain = Promise.resolve();
    this.outputStream = null;

    this.stats = {
      startedAt: nowIso(),
      lastSavedAt: null,
      processed: 0,
      succeeded: 0,
      skipped: 0,
      failed: 0,
      retried: 0,
      discovered: 0,
      dropped: 0
    };

    this.rateLimiter = new GlobalRateLimiter();
    this.robots = new RobotsTxtManager({
      userAgent: config.userAgent,
      timeoutMs: config.timeoutMs,
      logger
    });

    this.signalHandler = (signal) => {
      if (this.stopRequested) {
        return;
      }

      this.stopRequested = true;
      this.logger.warn(`${signal} received. Stopping gracefully after current requests.`);
    };
  }

  async run() {
    await this.initialize();
    process.on("SIGINT", this.signalHandler);
    process.on("SIGTERM", this.signalHandler);

    this.logger.info("Crawler started", {
      seeds: this.config.seeds,
      allowedDomains: this.config.allowedDomains,
      concurrency: this.config.concurrency,
      maxPages: this.config.maxPages
    });

    const workers = Array.from({ length: this.config.concurrency }, (_, index) =>
      this.workerLoop(index + 1)
    );
    await Promise.all(workers);

    await this.saveState(true);
    await this.closeOutput();

    process.off("SIGINT", this.signalHandler);
    process.off("SIGTERM", this.signalHandler);

    const summary = this.getSummary();
    this.logger.info("Crawler finished", summary);
    return summary;
  }

  async initialize() {
    const resumed = await this.restoreStateIfAvailable();
    for (const seed of this.config.seeds) {
      this.enqueue(seed);
    }

    await ensureParentDir(this.config.outputFile);

    if (this.config.clearOutputOnStart && !resumed) {
      await writeFile(this.config.outputFile, "", "utf8");
    }

    this.outputStream = createWriteStream(this.config.outputFile, { flags: "a" });
  }

  async restoreStateIfAvailable() {
    if (!this.config.resume) {
      return false;
    }

    if (!(await fileExists(this.config.stateFile))) {
      return false;
    }

    try {
      const saved = await readJsonFile(this.config.stateFile);
      const savedQueue = Array.isArray(saved.queue) ? saved.queue : [];
      const savedVisited = Array.isArray(saved.visited) ? saved.visited : [];
      const savedFailed = Array.isArray(saved.failed) ? saved.failed : [];

      this.queue = savedQueue.filter((entry) => typeof entry === "string");
      this.visited = new Set(
        savedVisited.filter((entry) => typeof entry === "string")
      );
      this.failed = savedFailed.filter(
        (entry) => entry && typeof entry.url === "string"
      );
      this.seen = new Set([
        ...this.queue,
        ...this.visited,
        ...this.failed.map((item) => item.url)
      ]);

      if (saved.stats && typeof saved.stats === "object") {
        this.stats = {
          ...this.stats,
          ...saved.stats,
          resumedAt: nowIso()
        };
      }

      this.stats.processed = this.visited.size;
      this.stats.discovered = this.seen.size;

      this.logger.info("State loaded from previous run", {
        stateFile: this.config.stateFile,
        queue: this.queue.length,
        visited: this.visited.size,
        failed: this.failed.length
      });
      return true;
    } catch (error) {
      this.logger.warn("State file exists but failed to load. Starting fresh.", {
        stateFile: this.config.stateFile,
        error: error?.message || String(error)
      });
      return false;
    }
  }

  enqueue(url) {
    if (this.seen.has(url)) {
      return false;
    }

    if (!isAllowedDomain(url, this.config.allowedDomains)) {
      return false;
    }

    if (this.queue.length >= this.config.maxQueueSize) {
      this.stats.dropped += 1;
      return false;
    }

    this.seen.add(url);
    this.queue.push(url);
    this.stats.discovered = this.seen.size;
    return true;
  }

  async workerLoop(workerId) {
    while (true) {
      if (this.stopRequested) {
        return;
      }

      if (this.visited.size >= this.config.maxPages) {
        return;
      }

      const nextUrl = this.queue.shift();
      if (!nextUrl) {
        if (this.inFlightCount === 0 && this.queue.length === 0) {
          return;
        }
        await sleep(120);
        continue;
      }

      if (this.visited.has(nextUrl)) {
        continue;
      }

      this.inFlightCount += 1;
      try {
        await this.processUrl(nextUrl, workerId);
      } catch (error) {
        this.logger.error("Unhandled error while processing URL", {
          url: nextUrl,
          workerId,
          error: error?.message || String(error)
        });
        await this.finalizeUrl(nextUrl, "failed");
      } finally {
        this.inFlightCount -= 1;
        await this.saveState(false);
      }
    }
  }

  async processUrl(url, workerId) {
    if (this.config.respectRobotsTxt) {
      const allowed = await this.robots.canFetch(url);
      if (!allowed) {
        await this.writeRecord({
          url,
          fetchedAt: nowIso(),
          result: "blocked_by_robots",
          workerId
        });
        await this.finalizeUrl(url, "skipped");
        return;
      }
    }

    const crawlDelayMs = this.config.respectRobotsTxt
      ? await this.robots.getCrawlDelayMs(url)
      : null;
    const effectiveDelayMs = Math.max(
      this.config.requestDelayMs,
      crawlDelayMs || 0
    );

    const fetched = await this.fetchWithRetry(url, effectiveDelayMs);
    const common = {
      url,
      fetchedAt: nowIso(),
      attempts: fetched.attempts,
      statusCode: fetched.statusCode ?? null
    };

    if (fetched.kind === "success") {
      const extracted = extractPageData({
        html: fetched.body,
        pageUrl: url,
        includeQueryString: this.config.includeQueryString,
        maxLinksPerPage: this.config.maxLinksPerPage
      });

      let newLinks = 0;
      for (const discoveredUrl of extracted.links) {
        if (this.enqueue(discoveredUrl)) {
          newLinks += 1;
        }
      }

      await this.writeRecord({
        ...common,
        result: "success",
        contentType: fetched.contentType,
        title: extracted.title,
        description: extracted.description,
        h1: extracted.h1,
        textSnippet: extracted.textSnippet,
        outgoingLinks: extracted.links.length,
        enqueuedLinks: newLinks
      });

      await this.finalizeUrl(url, "succeeded");
      this.logger.info("Fetched", {
        url,
        queue: this.queue.length,
        visited: this.visited.size,
        enqueuedLinks: newLinks
      });
      return;
    }

    if (fetched.kind === "non_html") {
      await this.writeRecord({
        ...common,
        result: "skipped_non_html",
        contentType: fetched.contentType
      });
      await this.finalizeUrl(url, "skipped");
      return;
    }

    if (fetched.kind === "too_large") {
      await this.writeRecord({
        ...common,
        result: "skipped_too_large",
        contentType: fetched.contentType,
        bytes: fetched.bytes
      });
      await this.finalizeUrl(url, "skipped");
      return;
    }

    if (fetched.kind === "http_error") {
      const failedEntry = {
        url,
        reason: `HTTP ${fetched.statusCode}`,
        fetchedAt: nowIso()
      };
      this.failed.push(failedEntry);
      await this.writeRecord({
        ...common,
        result: "failed_http_error",
        contentType: fetched.contentType,
        error: failedEntry.reason
      });
      await this.finalizeUrl(url, "failed");
      return;
    }

    const failedEntry = {
      url,
      reason: fetched.error || "Unknown network error",
      fetchedAt: nowIso()
    };
    this.failed.push(failedEntry);
    await this.writeRecord({
      ...common,
      result: "failed_network_error",
      error: failedEntry.reason
    });
    await this.finalizeUrl(url, "failed");
  }

  async fetchWithRetry(url, delayMs) {
    const maxAttempts = this.config.maxRetries + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      await this.rateLimiter.wait(delayMs);
      const result = await this.fetchOnce(url);

      if (result.kind === "success") {
        return { ...result, attempts: attempt };
      }

      if (result.kind === "non_html" || result.kind === "too_large") {
        return { ...result, attempts: attempt };
      }

      const canRetry =
        (result.kind === "http_error" && result.retryable) ||
        result.kind === "network_error";

      if (!canRetry || attempt >= maxAttempts) {
        return { ...result, attempts: attempt };
      }

      this.stats.retried += 1;
      const backoffMs =
        this.config.retryBaseDelayMs * 2 ** (attempt - 1) + jitter();
      await sleep(backoffMs);
    }

    return {
      kind: "network_error",
      attempts: maxAttempts,
      error: "retry loop exhausted unexpectedly"
    };
  }

  async fetchOnce(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await fetch(url, {
        headers: {
          "user-agent": this.config.userAgent,
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1"
        },
        redirect: "follow",
        signal: controller.signal
      });

      const statusCode = response.status;
      const contentType = response.headers.get("content-type") || "";
      if (!response.ok) {
        const retryable =
          statusCode === 408 || statusCode === 429 || statusCode >= 500;
        return {
          kind: "http_error",
          statusCode,
          contentType,
          retryable
        };
      }

      if (!isHtmlResponse(response)) {
        return {
          kind: "non_html",
          statusCode,
          contentType
        };
      }

      const declaredLength = Number(response.headers.get("content-length"));
      if (
        Number.isFinite(declaredLength) &&
        declaredLength > this.config.maxResponseBytes
      ) {
        return {
          kind: "too_large",
          statusCode,
          contentType,
          bytes: declaredLength
        };
      }

      const body = await response.text();
      const bytes = Buffer.byteLength(body);
      if (bytes > this.config.maxResponseBytes) {
        return {
          kind: "too_large",
          statusCode,
          contentType,
          bytes
        };
      }

      return {
        kind: "success",
        statusCode,
        contentType,
        body
      };
    } catch (error) {
      if (error?.name === "AbortError") {
        return {
          kind: "network_error",
          error: `request timeout after ${this.config.timeoutMs}ms`
        };
      }

      return {
        kind: "network_error",
        error: error?.message || String(error)
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async finalizeUrl(url, category) {
    if (this.visited.has(url)) {
      return;
    }

    this.visited.add(url);
    this.stats.processed += 1;

    if (category === "succeeded") {
      this.stats.succeeded += 1;
    } else if (category === "failed") {
      this.stats.failed += 1;
    } else {
      this.stats.skipped += 1;
    }

    this.processedSinceCheckpoint += 1;
  }

  async writeRecord(payload) {
    if (!this.outputStream) {
      throw new Error("Output stream is not initialized");
    }

    const line = `${JSON.stringify(payload)}\n`;
    const writable = this.outputStream.write(line);
    if (!writable) {
      await once(this.outputStream, "drain");
    }
  }

  async saveState(force) {
    const shouldSave = force || this.processedSinceCheckpoint >= this.config.checkpointEvery;
    if (!shouldSave) {
      return;
    }

    const snapshot = {
      version: 1,
      savedAt: nowIso(),
      queue: this.queue,
      visited: Array.from(this.visited),
      failed: this.failed,
      stats: {
        ...this.stats,
        queueLength: this.queue.length
      }
    };

    this.processedSinceCheckpoint = 0;

    this.saveChain = this.saveChain.then(async () => {
      await writeJsonAtomic(this.config.stateFile, snapshot);
      this.stats.lastSavedAt = snapshot.savedAt;
    });

    await this.saveChain;
  }

  async closeOutput() {
    if (!this.outputStream) {
      return;
    }

    await new Promise((resolve, reject) => {
      this.outputStream.once("error", reject);
      this.outputStream.end(() => resolve());
    });

    this.outputStream = null;
  }

  getSummary() {
    return {
      outputFile: this.config.outputFile,
      stateFile: this.config.stateFile,
      queueRemaining: this.queue.length,
      visited: this.visited.size,
      failed: this.failed.length,
      stats: this.stats
    };
  }
}
