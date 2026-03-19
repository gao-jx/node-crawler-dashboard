import { normalizeUrl } from "./utils.js";

const ENTITY_MAP = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'"
};

function decodeHtmlEntities(text) {
  return text.replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;|&#39;/g, (entity) => {
    return ENTITY_MAP[entity] || entity;
  });
}

function normalizeWhitespace(text) {
  return text.replace(/\s+/g, " ").trim();
}

function stripTags(text) {
  return text.replace(/<[^>]*>/g, " ");
}

function extractFirstTagContent(html, tagName) {
  const re = new RegExp(
    `<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`,
    "i"
  );
  const matched = html.match(re);
  if (!matched || !matched[1]) {
    return "";
  }
  return normalizeWhitespace(decodeHtmlEntities(stripTags(matched[1])));
}

function extractMetaDescription(html) {
  const patterns = [
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i,
    /<meta\b[^>]*content=["']([^"']*)["'][^>]*name=["']description["'][^>]*>/i
  ];

  for (const pattern of patterns) {
    const matched = html.match(pattern);
    if (matched && matched[1]) {
      return normalizeWhitespace(decodeHtmlEntities(matched[1]));
    }
  }
  return "";
}

function sanitizeHtmlForText(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, " ");
}

function extractLinksFromHtml(html, pageUrl, includeQueryString, maxLinksPerPage) {
  const links = [];
  const seen = new Set();
  const hrefRe = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;

  let match;
  while ((match = hrefRe.exec(html)) !== null) {
    if (links.length >= maxLinksPerPage) {
      break;
    }

    const rawHref = match[1] || match[2] || match[3] || "";
    const normalized = normalizeUrl(rawHref, {
      baseUrl: pageUrl,
      includeQueryString
    });

    if (!normalized || normalized === pageUrl || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    links.push(normalized);
  }

  return links;
}

export function extractPageData({
  html,
  pageUrl,
  includeQueryString = false,
  maxLinksPerPage = 200
}) {
  const title = extractFirstTagContent(html, "title");
  const h1 = extractFirstTagContent(html, "h1");
  const description = extractMetaDescription(html);

  const text = decodeHtmlEntities(stripTags(sanitizeHtmlForText(html)));
  const textSnippet = normalizeWhitespace(text).slice(0, 1000);
  const links = extractLinksFromHtml(
    html,
    pageUrl,
    includeQueryString,
    maxLinksPerPage
  );

  return {
    title,
    h1,
    description,
    textSnippet,
    links
  };
}
