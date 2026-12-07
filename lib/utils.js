import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { domainToASCII, domainToUnicode } from "node:url";
import {
  FETCH_MAX_ATTEMPTS,
  FETCH_RETRY_BASE_DELAY,
  RATE_LIMITING_HTTP_ERROR_CODE,
} from "./constants.js";

export const isValidDomain = (value) => {
  if (typeof value !== "string" || value.length > 253 || /[^a-z0-9.-]/.test(value)) return false;
  const labels = value.split(".");
  if (labels.length < 2) return false;
  const labelRegex = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const tldRegex = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
  if (!labels.every((label) => labelRegex.test(label)) || !tldRegex.test(labels.at(-1))) return false;
  if (!labels.some((label) => label.startsWith("xn--"))) return true;
  if (domainToASCII(value) !== value) return false;
  return labels.every((label) => {
    if (!label.startsWith("xn--")) return true;
    const decoded = domainToUnicode(label);
    return decoded !== label && decoded !== "" && domainToASCII(decoded) === label;
  });
};

export const extractDomain = (domain) => {
  const parts = domain.split(".");
  const extractedDomains = [];
  for (let i = 0; i < parts.length; i++) extractedDomains.unshift(parts.slice(i).join("."));
  return extractedDomains;
};

export const isComment = (value) =>
  value.startsWith("#") || value.startsWith("//") || value.startsWith("!") ||
  value.startsWith("/*") || value.startsWith("*/");

/**
 * Downloads sources sequentially into a caller-provided temporary file.
 * The caller should atomically rename the file only after this function succeeds.
 */
export const downloadFiles = async (filePath, urls) => {
  if (!Array.isArray(urls) || urls.length === 0) {
    throw new Error("No download URLs were configured; refusing to replace the existing list.");
  }

  const writeStream = createWriteStream(filePath, { flags: "w" });
  try {
    for (const url of urls) {
      let response;
      try {
        response = await fetch(url, { redirect: "follow" });
      } catch (error) {
        throw new Error(`Network/TLS failure downloading ${url}: ${error.message}`, { cause: error });
      }

      if (!response.ok) {
        const body = (await response.text()).slice(0, 300);
        throw new Error(`Download failed for ${url}: HTTP ${response.status}. ${body}`);
      }
      if (!response.body) throw new Error(`Download from ${url} returned an empty response body.`);

      const contentType = response.headers.get("content-type") || "";
      if (/text\/html/i.test(contentType)) {
        const body = (await response.clone().text()).slice(0, 200);
        throw new Error(`Expected a text blocklist from ${url}, received HTML: ${body}`);
      }

      let sourceBytes = 0;
      const countBytes = new Transform({
        transform(chunk, encoding, callback) {
          sourceBytes += chunk.length;
          callback(null, chunk);
        },
      });
      await pipeline(response.body, countBytes, writeStream, { end: false });
      if (sourceBytes === 0) throw new Error(`Download from ${url} was empty; refusing to accept it.`);
      if (!writeStream.write("\n")) await once(writeStream, "drain");
    }
    writeStream.end();
    await once(writeStream, "finish");
  } catch (error) {
    writeStream.destroy();
    throw error;
  }
};

export const readFile = async (filePath, onLine) => {
  try {
    const rl = createInterface({ input: createReadStream(filePath), crlfDelay: Infinity });
    rl.on("line", (line) => onLine(line, rl));
    await once(rl, "close");
  } catch (err) {
    console.error(`Error occurred while reading ${basename(filePath)} - ${err.toString()}`);
    throw err;
  }
};

export const memoize = (fn) => {
  const cache = new Map();
  return (...args) => {
    const key = args.join("-");
    if (cache.has(key)) return cache.get(key);
    const result = fn(...args);
    cache.set(key, result);
    return result;
  };
};

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const retryAfterMs = (response) => {
  const value = response?.headers?.get("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
};

async function sendMessageToWebhook(url, message) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: message, body: message }),
    });
    if (!response.ok) throw new Error(`HTTP error! Status: ${response.status}`);
    return true;
  } catch (error) {
    console.error("Error sending message to webhook:", error);
    return false;
  }
}

export async function notifyWebhook(msg) {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (webhookUrl && /^https:\/\//i.test(webhookUrl)) {
    await sendMessageToWebhook(webhookUrl, `CGPS: ${msg}`);
  }
}

/**
 * Retries transient network and HTTP failures only. Permanent 4xx responses fail
 * immediately; response is checked before status access to handle fetch exceptions.
 */
export const fetchRetry = async (...args) => {
  let lastError;
  for (let attempt = 1; attempt <= FETCH_MAX_ATTEMPTS; attempt++) {
    let response;
    try {
      response = await fetch(...args);
      if (response.ok) return response;

      const body = (await response.clone().text()).slice(0, 1000);
      const edgeRateLimit = response.status === 403 &&
        /rate.?limit|temporarily banned|too many requests/i.test(body);
      const retryable = response.status === RATE_LIMITING_HTTP_ERROR_CODE ||
        response.status === 408 || response.status === 425 ||
        response.status === 500 || response.status === 502 ||
        response.status === 503 || response.status === 504 || edgeRateLimit;
      if (!retryable) {
        throw new Error(`HTTP ${response.status}: ${body || response.statusText}`);
      }
      lastError = new Error(`HTTP ${response.status}: ${body || response.statusText}`);
    } catch (error) {
      // A non-retryable HTTP error is deliberately surfaced immediately.
      if (/^HTTP (?!408|425|429|500|502|503|504)/.test(error.message)) throw error;
      lastError = error;
    }

    if (attempt === FETCH_MAX_ATTEMPTS) break;

    const retryAfter = retryAfterMs(response);
    const exponential = Math.min(120000, FETCH_RETRY_BASE_DELAY * (2 ** (attempt - 1)));
    const jitter = Math.floor(Math.random() * Math.min(1000, exponential * 0.2));
    const delay = Math.min(120000, retryAfter ?? (exponential + jitter));
    console.warn(`Request failed (${lastError.message}). Retrying in ${Math.ceil(delay / 1000)}s (attempt ${attempt}/${FETCH_MAX_ATTEMPTS}).`);
    await wait(delay);
  }

  await notifyWebhook(`Request failed after ${FETCH_MAX_ATTEMPTS} attempts: ${lastError?.message || "unknown error"}`);
  throw lastError || new Error("Request failed after maximum retry attempts.");
};