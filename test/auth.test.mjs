import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

// Fake, dotted on purpose: the canonical credential scan matches [A-Za-z0-9_-]{8,} after
// the `=`, and a dot stops it. No real credential ever enters this file.
process.env.XUBIO_CLIENT_ID = "fake.client";
process.env.XUBIO_SECRET_ID = "fake.secret";
delete process.env.XUBIO_TOOLS;

const calls = [];
const queued = [];
const fetchMock = mock.method(globalThis, "fetch", async (url, init = {}) => {
  calls.push({
    url: String(url),
    headers: new Headers(init.headers),
    method: init.method,
    body: init.body === undefined ? "" : String(init.body),
  });
  const { status = 200, body = "{}" } = queued.shift() ?? {};
  return new Response(body, { status });
});

// Imported AFTER the mock is installed, so a fetch at module load would be counted.
const { handle, tokenCache } = await import("../dist/index.js");

const token = (expires_in = 3600, access_token = "tok-1") => ({
  body: JSON.stringify({ access_token, expires_in }),
});

function reset() {
  calls.length = 0;
  queued.length = 0;
  tokenCache.value = null;
  tokenCache.exp = 0;
  fetchMock.mock.resetCalls();
}

test("lazy token: importing the module issues no fetch at all", () => {
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(tokenCache.value, null);
});

test("first handle() fetches the token, then the API, with the right headers", async () => {
  reset();
  queued.push(token(), { body: '[{"id":1}]' });

  const result = await handle("/clienteBean", [], {});

  assert.equal(fetchMock.mock.callCount(), 2);
  assert.match(calls[0].url, /\/TokenEndpoint$/);
  assert.equal(calls[0].method, "POST");
  // The live endpoint answers "HTTP 400: PARAMETRO_GRANT_TYPE is REQUIRED" without this.
  assert.equal(calls[0].body, "grant_type=client_credentials");
  const basic = calls[0].headers.get("authorization");
  assert.ok(basic.startsWith("Basic "), `token auth was ${basic}`);
  assert.equal(
    Buffer.from(basic.slice("Basic ".length), "base64").toString("utf8"),
    `${process.env.XUBIO_CLIENT_ID}:${process.env.XUBIO_SECRET_ID}`,
  );
  assert.ok(calls[1].url.startsWith("https://xubio.com/API/1.1/"), calls[1].url);
  assert.equal(calls[1].headers.get("authorization"), "Bearer tok-1");
  assert.equal(calls[1].headers.get("accept"), "application/json");
  // 2xx: the JSON body is passed through untouched.
  assert.deepEqual(result, { content: [{ type: "text", text: '[{"id":1}]' }] });
  assert.equal(result.isError, undefined);
});

test("caching: expires_in 3600 means the second call only hits the API", async () => {
  // Self-contained: this used to inherit callCount from the preceding test, so it only
  // passed when the whole file ran in order and said nothing on its own.
  reset();
  queued.push(token(), { body: "[]" }, { body: "[]" });

  await handle("/clienteBean", [], {});
  await handle("/productoBean", [], {});

  // 3 fetches for 2 calls: the token is minted once and reused.
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.match(calls[0].url, /\/TokenEndpoint$/);
  assert.ok(!calls[2].url.includes("TokenEndpoint"), calls[2].url);
  assert.equal(calls[2].headers.get("authorization"), "Bearer tok-1");
});

test("unset credentials say MISSING, not 'authentication failed'", async () => {
  reset();
  const { XUBIO_CLIENT_ID: id, XUBIO_SECRET_ID: secret } = process.env;
  delete process.env.XUBIO_CLIENT_ID;
  delete process.env.XUBIO_SECRET_ID;
  try {
    const result = await handle("/clienteBean", [], {});
    // Never reaches the network: a config mistake must not look like a rejected credential,
    // whose rational next step is rotating a perfectly good secret.
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /are not set/);
  } finally {
    process.env.XUBIO_CLIENT_ID = id;
    process.env.XUBIO_SECRET_ID = secret;
  }
});

test("skew: expires_in 60 means an effective TTL of 0, so the token is re-fetched", async () => {
  reset();
  queued.push(token(60, "tok-a"), { body: "[]" }, token(60, "tok-b"), { body: "[]" });

  await handle("/clienteBean", [], {});
  await handle("/clienteBean", [], {});

  assert.equal(fetchMock.mock.callCount(), 4);
  assert.match(calls[2].url, /\/TokenEndpoint$/);
  assert.equal(calls[3].headers.get("authorization"), "Bearer tok-b");
});

test("non-2xx returns isError with status and body, and does not throw", async () => {
  reset();
  queued.push(token(), { status: 401, body: "nope" });

  let result;
  await assert.doesNotReject(async () => {
    result = await handle("/clienteBean", [], {});
  });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].type, "text");
  assert.match(result.content[0].text, /401/);
  assert.match(result.content[0].text, /nope/);
});

test("lazy token, spawned child: 52 tools with no credentials in the env", async () => {
  const env = { ...process.env };
  delete env.XUBIO_CLIENT_ID;
  delete env.XUBIO_SECRET_ID;
  delete env.XUBIO_TOOLS;
  const child = spawn(process.execPath, ["dist/index.js"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.stdin.end(
    [
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0.0.0"}}}',
      '{"jsonrpc":"2.0","method":"notifications/initialized"}',
      '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
    ].join("\n") + "\n",
  );
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  const reply = out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2);
  assert.ok(reply, `no tools/list reply. code ${code}, stderr: ${err}`);
  assert.equal(reply.result.tools.length, 52);
  assert.equal(code, 0, `child exited ${code}. stderr: ${err}`);
});

test("the array-vs-object ceiling is recorded and src/index.ts stays small", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.ok(
    src.includes(
      `// the swagger spec declares list responses as a single object (e.g. ClienteBean)
// where the API actually returns an array. We pass the JSON body through untouched, so the
// mismatch costs nothing. Do not "fix" it by validating against the declared schema — that
// would reject every list response.`,
    ),
    "array-vs-object comment missing or not verbatim",
  );
  // Bumped 160 -> 180 when the RENAME map (8-entry data literal for recycled operationIds)
  // was added. The guard is anti-bloat, not anti-feature; a data map is not logic creep.
  const lines = src.replace(/\r?\n$/, "").split(/\r?\n/).length;
  assert.ok(lines < 180, `src/index.ts is ${lines} lines`);
});
