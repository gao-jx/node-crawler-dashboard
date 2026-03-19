import { URL } from "node:url";

function parseRobotsText(rawText) {
  const groups = [];
  let currentGroup = null;
  let hasSeenGroupDirective = false;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line) {
      continue;
    }

    const separator = line.indexOf(":");
    if (separator <= 0) {
      continue;
    }

    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (key === "user-agent") {
      if (!currentGroup || hasSeenGroupDirective) {
        currentGroup = { agents: [], rules: [], crawlDelaySec: null };
        groups.push(currentGroup);
        hasSeenGroupDirective = false;
      }

      if (value) {
        currentGroup.agents.push(value.toLowerCase());
      }
      continue;
    }

    if (!currentGroup) {
      continue;
    }

    if (key === "allow" || key === "disallow") {
      currentGroup.rules.push({ type: key, pattern: value });
      hasSeenGroupDirective = true;
      continue;
    }

    if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        currentGroup.crawlDelaySec = seconds;
      }
      hasSeenGroupDirective = true;
    }
  }

  return groups.filter((group) => group.agents.length > 0);
}

function normalizeUserAgentToken(userAgent) {
  const token = String(userAgent).toLowerCase().trim().split(/[\s/]/)[0];
  return token || "*";
}

function selectMatchingGroups(groups, userAgentToken) {
  let bestSpecificity = -1;
  let selected = [];

  for (const group of groups) {
    let groupSpecificity = -1;

    for (const agent of group.agents) {
      if (agent === "*") {
        groupSpecificity = Math.max(groupSpecificity, 0);
      } else if (userAgentToken.includes(agent)) {
        groupSpecificity = Math.max(groupSpecificity, agent.length);
      }
    }

    if (groupSpecificity < 0) {
      continue;
    }

    if (groupSpecificity > bestSpecificity) {
      bestSpecificity = groupSpecificity;
      selected = [group];
      continue;
    }

    if (groupSpecificity === bestSpecificity) {
      selected.push(group);
    }
  }

  return selected;
}

function matchRuleLength(path, rawPattern) {
  if (!rawPattern) {
    return -1;
  }

  let pattern = rawPattern;
  let endAnchored = false;

  if (pattern.endsWith("$")) {
    pattern = pattern.slice(0, -1);
    endAnchored = true;
  }

  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  const re = new RegExp(`^${escaped}${endAnchored ? "$" : ""}`);
  return re.test(path) ? rawPattern.length : -1;
}

function isPathAllowed(pathWithQuery, groups) {
  const allRules = groups.flatMap((group) => group.rules || []);

  let bestAllow = -1;
  let bestDisallow = -1;

  for (const rule of allRules) {
    const length = matchRuleLength(pathWithQuery, rule.pattern);
    if (length < 0) {
      continue;
    }

    if (rule.type === "allow") {
      bestAllow = Math.max(bestAllow, length);
      continue;
    }

    if (rule.type === "disallow") {
      bestDisallow = Math.max(bestDisallow, length);
    }
  }

  if (bestAllow < 0 && bestDisallow < 0) {
    return true;
  }

  return bestAllow >= bestDisallow;
}

function extractCrawlDelayMs(groups) {
  const delays = groups
    .map((group) => group.crawlDelaySec)
    .filter((value) => typeof value === "number" && Number.isFinite(value));

  if (delays.length === 0) {
    return null;
  }

  return Math.max(...delays) * 1000;
}

async function fetchWithTimeout(url, timeoutMs, userAgent) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      headers: {
        "user-agent": userAgent,
        accept: "text/plain,*/*;q=0.1"
      },
      signal: controller.signal
    });

    if (!response.ok) {
      return null;
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

export class RobotsTxtManager {
  constructor({ userAgent, timeoutMs, logger }) {
    this.userAgent = userAgent;
    this.userAgentToken = normalizeUserAgentToken(userAgent);
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.policyCache = new Map();
  }

  async canFetch(url) {
    const parsedUrl = new URL(url);
    const policy = await this.getPolicy(parsedUrl.origin);
    if (!policy) {
      return true;
    }

    const matchingGroups = selectMatchingGroups(policy.groups, this.userAgentToken);
    if (matchingGroups.length === 0) {
      return true;
    }

    const pathWithQuery = `${parsedUrl.pathname}${parsedUrl.search}`;
    return isPathAllowed(pathWithQuery, matchingGroups);
  }

  async getCrawlDelayMs(url) {
    const parsedUrl = new URL(url);
    const policy = await this.getPolicy(parsedUrl.origin);
    if (!policy) {
      return null;
    }

    const matchingGroups = selectMatchingGroups(policy.groups, this.userAgentToken);
    if (matchingGroups.length === 0) {
      return null;
    }

    return extractCrawlDelayMs(matchingGroups);
  }

  async getPolicy(origin) {
    if (!this.policyCache.has(origin)) {
      this.policyCache.set(origin, this.fetchPolicy(origin));
    }
    return this.policyCache.get(origin);
  }

  async fetchPolicy(origin) {
    const robotsUrl = `${origin}/robots.txt`;
    try {
      const content = await fetchWithTimeout(
        robotsUrl,
        this.timeoutMs,
        this.userAgent
      );
      if (!content) {
        this.logger.debug("robots.txt missing or unreachable, using allow-all", {
          origin
        });
        return { groups: [] };
      }

      return { groups: parseRobotsText(content) };
    } catch (error) {
      this.logger.warn("robots.txt fetch failed, using allow-all", {
        origin,
        error: error?.message || String(error)
      });
      return { groups: [] };
    }
  }
}
