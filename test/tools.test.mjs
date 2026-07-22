import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const FRAMES = [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0.0.0"}}}',
  '{"jsonrpc":"2.0","method":"notifications/initialized"}',
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
];

// credentials are deleted from the child env — the server must boot without them.
function list(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.XUBIO_CLIENT_ID;
  delete env.XUBIO_SECRET_ID;
  if (!("XUBIO_TOOLS" in extraEnv)) delete env.XUBIO_TOOLS;
  const child = spawn(process.execPath, ["dist/index.js"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.stdin.end(FRAMES.join("\n") + "\n");
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      const messages = out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      const reply = messages.find((m) => m.id === 2);
      assert.ok(reply, `no tools/list reply. code ${code}, stderr: ${err}`);
      resolve({ code, err, tools: reply.result.tools });
    });
  });
}

const SRC = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

// Read off a real tools/list run and pasted here, not re-derived from swagger.json.
const CLIENTE_PROPS = [
  "activo",
  "esCliente",
  "nombre",
  "tipoIdentificacion",
  "dummyexample",
  "esclienteextranjero",
  "numeroIdentificacion",
  "email",
];

test("a blank XUBIO_TOOLS means no filter, not zero tools", async () => {
  // Registering zero tools makes the SDK omit the tools capability, so tools/list answers
  // -32601 Method not found and the server looks broken rather than misconfigured.
  for (const blank of ["", "   ", ",,"]) {
    const { tools } = await list({ XUBIO_TOOLS: blank });
    assert.equal(tools.length, 52, `XUBIO_TOOLS=${JSON.stringify(blank)}`);
  }
});

test("an XUBIO_TOOLS that matches nothing fails loudly at startup", async () => {
  // A typo'd filter must not yield a silently toolless server answering -32601.
  const env = { ...process.env, XUBIO_TOOLS: "getNoSuchBeanz" };
  const child = spawn(process.execPath, ["dist/index.js"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.stdin.end(FRAMES.join("\n") + "\n");
  const code = await new Promise((resolve) => child.on("close", resolve));

  assert.notEqual(code, 0, "server should exit non-zero");
  assert.match(err, /XUBIO_TOOLS matched no operationId: getNoSuchBeanz/);
});

test("clean env lists all 52 GET tools", async () => {
  const { code, err, tools } = await list();
  assert.equal(tools.length, 52, `stderr: ${err}`);
  assert.equal(new Set(tools.map((t) => t.name)).size, 52);
  for (const t of tools) {
    assert.match(t.name, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(typeof t.description, "string");
    assert.ok(t.description.length > 0, `empty description on ${t.name}`);
    assert.equal(t.inputSchema.type, "object");
    for (const [k, v] of Object.entries(t.inputSchema.properties ?? {})) {
      assert.ok(["string", "integer", "boolean"].includes(v.type), `${t.name}.${k} is ${v.type}`);
    }
  }
  assert.equal(code, 0, `child exited ${code}. stderr: ${err}`);
});

test("no write operations are registered", async () => {
  const { tools } = await list();
  assert.ok(tools.every((t) => !/^(post|put|delete)/i.test(t.name)));
  assert.ok(tools.every((t) => !/facturar|solicitarCAE/i.test(t.name)));
});

test("getClienteBeans exposes its 8 documented properties, all optional", async () => {
  const { tools } = await list();
  const t = tools.find((x) => x.name === "getClienteBeans");
  assert.ok(t, "getClienteBeans missing");
  assert.deepEqual(Object.keys(t.inputSchema.properties), CLIENTE_PROPS);
  assert.equal(Object.keys(t.inputSchema.properties).length, 8);
  // Every one of the 8 is optional in the spec, so JSON Schema carries no `required` key.
  assert.equal(t.inputSchema.required, undefined);
});

test("path params are required and z.number().int() serialises to integer", async () => {
  const { tools } = await list();
  const t = tools.find((x) => x.name === "getClienteBean");
  assert.ok(t, "getClienteBean missing");
  assert.deepEqual(t.inputSchema.required, ["id"]);
  assert.equal(t.inputSchema.properties.id.type, "integer");
});

test("recycled Xubio operationIds are renamed to what they actually return", async () => {
  const { tools } = await list();
  const names = new Set(tools.map((t) => t.name));
  // new name -> the stale operationId it replaces (spec ships these under a lying name).
  const renamed = {
    getOrdenCompraBeans: "getClienteBeans_1",
    getPresupuestoBeans: "getClienteBeans_2",
    getProductoCompraBeans: "gets",
    getProductoVentaBeans: "gets_1",
    getPagoBeans: "getFacturaCompraBeans_1",
    getBancoBeans: "getCategoriasFiscales",
    getCategoriaFiscalBeans: "getCategoriasFiscales_1",
    getUrlPdfComprobante: "getUrlPdf",
  };
  for (const [neu, old] of Object.entries(renamed)) {
    assert.ok(names.has(neu), `renamed tool ${neu} missing`);
    assert.ok(!names.has(old), `stale operationId ${old} still registered`);
  }
  // The real getClienteBeans (the actual Clientes endpoint) must survive untouched.
  assert.ok(names.has("getClienteBeans"), "real getClienteBeans lost in the rename");
  assert.equal(tools.length, 52);
});

test("XUBIO_TOOLS matches the renamed name, not the stale operationId", async () => {
  const { tools } = await list({ XUBIO_TOOLS: "getProductoCompraBeans" });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "getProductoCompraBeans");

  // The old id "gets" must no longer match anything. Spawn directly, not via list(): its
  // close-handler assert.ok would surface a matchless server as an uncaught exception.
  const env = { ...process.env, XUBIO_TOOLS: "gets" };
  const child = spawn(process.execPath, ["dist/index.js"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.stdin.end(FRAMES.join("\n") + "\n");
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.notEqual(code, 0, "filtering by the stale id 'gets' should fail loudly");
  assert.match(err, /XUBIO_TOOLS matched no operationId: gets/);
});

test("XUBIO_TOOLS narrows the set to one", async () => {
  const { tools } = await list({ XUBIO_TOOLS: "getClienteBeans" });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "getClienteBeans");
});

test("XUBIO_TOOLS narrows the set to two, trimming whitespace", async () => {
  const { tools } = await list({ XUBIO_TOOLS: "getClienteBeans, getProductoStockBean" });
  assert.equal(tools.length, 2);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["getClienteBeans", "getProductoStockBean"]);
});

test("the ping scaffold is gone and the pagination ceiling is recorded", () => {
  // Match the tool, not the substring: a bare /ping/ also fires on ordinary English in a
  // comment ("mapping", "stripping"), which would fail this suite for no reason.
  assert.ok(
    !/registerTool\(\s*["']ping["']|"ping"/.test(SRC),
    "ping tool still present in src/index.ts",
  );
  assert.ok(
    SRC.includes(
      `// /comprobanteVentaBean and /comprobanteCompraBean paginate via HTTP headers
// (minimalVersion, lastTransactionID, limit) documented only in prose — they are NOT
// swagger parameters, so this generator cannot see them. Ceiling: one un-paginated page
// per call, which is fine until an account is big enough to time out. Upgrade path: a
// per-endpoint header override map passed into the fetch. Add it when that actually happens.`,
    ),
    "header-pagination comment missing or not verbatim",
  );
});
