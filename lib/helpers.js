import {
  ACCOUNT_EMAIL,
  ACCOUNT_ID,
  API_HOST,
  API_KEY,
  API_TOKEN,
} from "./constants.js";
import { fetchRetry } from "./utils.js";

if (!globalThis.fetch) {
  console.warn(
    "\nIMPORTANT: Your Node.js version doesn't have native fetch support. Please use a supported Node.js release with native fetch.\n"
  );
}

/**
 * Fires a Cloudflare API request and preserves useful API error details.
 * @param {string} url
 * @param {RequestInit} options
 */
const request = async (url, options = {}) => {
  if (!(API_TOKEN || API_KEY) || !ACCOUNT_ID) {
    throw new Error(
      "CLOUDFLARE_API_TOKEN (or legacy CLOUDFLARE_API_KEY) and CLOUDFLARE_ACCOUNT_ID are required."
    );
  }

  if (API_KEY && !ACCOUNT_EMAIL) {
    throw new Error("CLOUDFLARE_ACCOUNT_EMAIL is required when using the legacy Global API Key.");
  }

  const authHeaders = API_TOKEN
    ? { Authorization: `Bearer ${API_TOKEN}` }
    : {
        Authorization: `Bearer ${API_KEY}`,
        "X-Auth-Email": ACCOUNT_EMAIL,
        "X-Auth-Key": API_KEY,
      };

  const response = await fetchRetry(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
      ...authHeaders,
    },
  });

  const text = await response.text();
  if (!text) return null;

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const contentType = response.headers.get("content-type") || "unknown";
    throw new Error(
      `Cloudflare returned a non-JSON response (HTTP ${response.status}, content-type: ${contentType}). This can indicate an edge rate limit or proxy error. Response: ${text.slice(0, 500)}`
    );
  }

  if (data?.success === false) {
    const messages = Array.isArray(data.errors)
      ? data.errors.map((item) => item.message || JSON.stringify(item)).join("; ")
      : "Cloudflare reported success=false";
    throw new Error(`Cloudflare API error: ${messages}`);
  }

  return data;
};

/**
 * Fires request to the Zero Trust gateway.
 * @param {string} path
 * @param {RequestInit} options
 */
export const requestGateway = (path, options) =>
  request(`${API_HOST}/accounts/${ACCOUNT_ID}/gateway${path}`, options);

/**
 * Normalizes a domain.
 * @param {string} value
 * @param {boolean} isAllowlisting
 * @returns {string}
 */
export const normalizeDomain = (value, isAllowlisting) => {
  const init = isAllowlisting ? value.replace("@@||", "") : value;
  return init
    .replace(/(0\.0\.0\.0|127\.0\.0\.1|::1|::)\s+/, "")
    .replace("||", "")
    .replace("^$important", "")
    .replace("*.", "")
    .replace("^", "");
};