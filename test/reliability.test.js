import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadFiles, fetchRetry } from "../lib/utils.js";

test("downloadFiles writes successful sources in order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cgps-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "lists.txt");
  let call = 0;
  t.mock.method(globalThis, "fetch", async () => {
    call++;
    return new Response(call === 1 ? "one.example\n" : "two.example\n", {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  });
  await downloadFiles(target, ["https://one.invalid/list", "https://two.invalid/list"]);
  assert.equal(await readFile(target, "utf8"), "one.example\n\ntwo.example\n\n");
});

test("downloadFiles rejects HTTP errors instead of accepting error pages", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cgps-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () =>
    new Response("upstream unavailable", { status: 503, headers: { "content-type": "text/plain" } })
  );
  await assert.rejects(
    downloadFiles(join(dir, "lists.txt"), ["https://one.invalid/list"]),
    /HTTP 503/
  );
});

test("downloadFiles rejects HTML responses", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cgps-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () =>
    new Response("<html>blocked</html>", { status: 200, headers: { "content-type": "text/html" } })
  );
  await assert.rejects(
    downloadFiles(join(dir, "lists.txt"), ["https://one.invalid/list"]),
    /received HTML/
  );
});

test("fetchRetry does not retry permanent client errors", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("invalid token", { status: 401 });
  });
  await assert.rejects(fetchRetry("https://api.cloudflare.com"), /HTTP 401/);
  assert.equal(calls, 1);
});
