import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const FRAMES = [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0.0.0"}}}',
  '{"jsonrpc":"2.0","method":"notifications/initialized"}',
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
];

// no credentials in the child env — the server must boot without them.
function run() {
  const env = { ...process.env };
  delete env.XUBIO_CLIENT_ID;
  delete env.XUBIO_SECRET_ID;
  const child = spawn(process.execPath, ["dist/index.js"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.stdin.end(FRAMES.join("\n") + "\n");
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, err, messages: out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) }));
  });
}

test("initialize and tools/list over stdio", async () => {
  const { code, err, messages } = await run();
  assert.equal(messages.length, 2, `expected 2 responses, got ${messages.length}. stderr: ${err}`);

  const init = messages.find((m) => m.id === 1);
  assert.ok(init, "no response with id 1");
  assert.equal(typeof init.result.serverInfo.name, "string");

  const list = messages.find((m) => m.id === 2);
  assert.ok(list, "no response with id 2");
  const tool = list.result.tools.find((t) => t.name === "getClienteBeans");
  assert.ok(tool, "getClienteBeans missing from tools/list");
  // Proves inputSchema was a ZodRawShape, not z.object({...}).
  assert.equal(tool.inputSchema.type, "object");
  assert.equal(tool.inputSchema.properties.nombre.type, "string");

  assert.equal(code, 0, `child exited ${code}. stderr: ${err}`);
});
