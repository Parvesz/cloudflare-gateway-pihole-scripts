import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  LIST_TYPE,
  PROCESSING_FILENAME,
  RECOMMENDED_ALLOWLIST_URLS,
  RECOMMENDED_BLOCKLIST_URLS,
  USER_DEFINED_ALLOWLIST_URLS,
  USER_DEFINED_BLOCKLIST_URLS,
} from "./lib/constants.js";
import { downloadFiles } from "./lib/utils.js";

const allowlistUrls = USER_DEFINED_ALLOWLIST_URLS || RECOMMENDED_ALLOWLIST_URLS;
const blocklistUrls = USER_DEFINED_BLOCKLIST_URLS || RECOMMENDED_BLOCKLIST_URLS;
const listType = process.argv[2];

const downloadLists = async (filename, urls) => {
  const filePath = resolve(`./${filename}`);
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await downloadFiles(temporaryPath, urls);
    await rename(temporaryPath, filePath);

    console.log(`Done. The ${filename} file contains merged data from the following list(s):`);
    console.log(urls.map((url, index) => `${index + 1}. ${url}`).join("\n"));
  } catch (err) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    console.error(`An error occurred while processing ${filename}; the previous file was preserved:\n`, err);
    console.error("URLs:\n", urls);
    throw err;
  }
};

switch (listType) {
  case LIST_TYPE.ALLOWLIST:
    await downloadLists(PROCESSING_FILENAME.ALLOWLIST, allowlistUrls);
    break;
  case LIST_TYPE.BLOCKLIST:
    await downloadLists(PROCESSING_FILENAME.BLOCKLIST, blocklistUrls);
    break;
  default:
    await Promise.all([
      downloadLists(PROCESSING_FILENAME.ALLOWLIST, allowlistUrls),
      downloadLists(PROCESSING_FILENAME.BLOCKLIST, blocklistUrls),
    ]);
}