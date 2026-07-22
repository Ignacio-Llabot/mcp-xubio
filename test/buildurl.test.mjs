import test from "node:test";
import assert from "node:assert/strict";
import { buildUrl } from "../dist/index.js";

const BASE = "https://xubio.com/API/1.1";

test("bare path, no params, no args", () => {
  assert.strictEqual(buildUrl("/clienteBean", [], {}), `${BASE}/clienteBean`);
});

test("path placeholder is substituted and not repeated in the query", () => {
  const url = buildUrl("/clienteBean/{id}", [{ name: "id", in: "path" }], { id: 42 });
  assert.strictEqual(url, `${BASE}/clienteBean/42`);
  assert.ok(!url.includes("?"));
});

test("query param is appended and URL-encoded (space becomes +)", () => {
  assert.strictEqual(
    buildUrl("/clienteBean", [{ name: "nombre", in: "query" }], { nombre: "ACME SA" }),
    `${BASE}/clienteBean?nombre=ACME+SA`,
  );
});

test("reserved characters are percent-encoded", () => {
  assert.strictEqual(
    buildUrl("/clienteBean", [{ name: "nombre", in: "query" }], { nombre: "A&B/C" }),
    `${BASE}/clienteBean?nombre=A%26B%2FC`,
  );
});

test("undefined values are skipped entirely — no bare ?", () => {
  const url = buildUrl("/clienteBean", [{ name: "nombre", in: "query" }], { nombre: undefined });
  assert.strictEqual(url, `${BASE}/clienteBean`);
  assert.ok(!url.includes("?"));
});

test("mixed path and query in one call", () => {
  const url = buildUrl(
    "/clienteBean/{id}",
    [{ name: "id", in: "path" }, { name: "nombre", in: "query" }],
    { id: 7, nombre: "ACME" },
  );
  assert.strictEqual(url, `${BASE}/clienteBean/7?nombre=ACME`);
  assert.ok(!url.includes("{"));
});

test("two query params are joined with &", () => {
  assert.strictEqual(
    buildUrl(
      "/comprobanteVentaBean",
      [{ name: "fechaDesde", in: "query" }, { name: "limit", in: "query" }],
      { fechaDesde: "2026-01-01", limit: 50 },
    ),
    `${BASE}/comprobanteVentaBean?fechaDesde=2026-01-01&limit=50`,
  );
});

test("false and 0 survive — only undefined is skipped", () => {
  assert.strictEqual(
    buildUrl("/clienteBean", [{ name: "activo", in: "query" }], { activo: false }),
    `${BASE}/clienteBean?activo=false`,
  );
  assert.strictEqual(
    buildUrl("/clienteBean", [{ name: "offset", in: "query" }], { offset: 0 }),
    `${BASE}/clienteBean?offset=0`,
  );
});

test("undeclared args are still emitted, never silently dropped", () => {
  assert.strictEqual(buildUrl("/clienteBean", [], { foo: "bar" }), `${BASE}/clienteBean?foo=bar`);
});

test("declared path param absent from args leaves the placeholder literal", () => {
  assert.strictEqual(
    buildUrl("/clienteBean/{id}", [{ name: "id", in: "path" }], {}),
    `${BASE}/clienteBean/{id}`,
  );
});
