#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { Crawler } from "./crawler.js";
import { createLogger } from "./logger.js";

function printHelp() {
  console.log(`Usage:
  node src/index.js --config crawler.config.json [--no-resume] [--fresh]

Options:
  --config <path>   Config file path (JSON)
  --no-resume       Ignore old state file
  --fresh           Same as --no-resume and clear output on start
  --help            Show help
`);
}

function parseArgs(argv) {
  const options = {
    configPath: "crawler.config.json",
    overrides: {}
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help") {
      options.help = true;
      continue;
    }

    if (arg === "--config") {
      const path = argv[i + 1];
      if (!path) {
        throw new Error("Missing value after --config");
      }
      options.configPath = path;
      i += 1;
      continue;
    }

    if (arg === "--no-resume") {
      options.overrides.resume = false;
      continue;
    }

    if (arg === "--fresh") {
      options.overrides.resume = false;
      options.overrides.clearOutputOnStart = true;
      continue;
    }

    throw new Error(`Unknown option: ${arg}`);
  }

  return options;
}

async function main() {
  try {
    const { configPath, overrides, help } = parseArgs(process.argv.slice(2));
    if (help) {
      printHelp();
      return;
    }

    const config = await loadConfig(configPath, overrides);
    const logger = createLogger(config.logLevel);
    const crawler = new Crawler(config, logger);
    await crawler.run();
  } catch (error) {
    console.error(`[ERROR] ${error?.message || String(error)}`);
    process.exitCode = 1;
  }
}

main();
