import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z, type ZodRawShape } from "zod";

const server = new McpServer({ name: "mcp-xubio", version: "0.1.0" });

export type SwaggerParam = {
  name: string;
  in?: string;
  type?: string;
  required?: boolean;
  description?: string;
};

// `params` is declared but unread — the rule is positional, not schema-driven:
// whatever matches a {placeholder} is a path value, everything left over is a query param,
// declared or not. Ceiling: an arg the API does not know about is still sent. Upgrade path:
// filter against `params` here. Do that only if Xubio starts rejecting unknown query keys.
export function buildUrl(
  path: string,
  params: SwaggerParam[],
  args: Record<string, unknown>,
): string {
  const rest = { ...args };
  const filled = path.replace(/\{(\w+)\}/g, (placeholder, key: string) => {
    if (rest[key] === undefined) return placeholder;
    const value = encodeURIComponent(String(rest[key]));
    delete rest[key];
    return value;
  });
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) query.append(key, String(value));
  }
  const suffix = query.toString();
  return `https://xubio.com/API/1.1${filled}${suffix ? `?${suffix}` : ""}`;
}

export const tokenCache = { value: null as string | null, exp: 0 };

export async function getToken(): Promise<string> {
  if (tokenCache.value && Date.now() < tokenCache.exp) return tokenCache.value;
  const basic = Buffer.from(
    `${process.env.XUBIO_CLIENT_ID}:${process.env.XUBIO_SECRET_ID}`,
  ).toString("base64");
  const res = await fetch("https://xubio.com/API/1.1/TokenEndpoint", {
    method: "POST",
    headers: { Authorization: `Basic ${basic}` },
    // Basic auth alone gets "HTTP 400: PARAMETRO_GRANT_TYPE is REQUIRED" from the live
    // endpoint — observed, not guessed. URLSearchParams sets the form content-type for us.
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  tokenCache.value = body.access_token;
  // 60s of clock skew between Xubio minting the token and us actually using it.
  tokenCache.exp = Date.now() + (body.expires_in - 60) * 1000;
  return body.access_token;
}

const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

// the swagger spec declares list responses as a single object (e.g. ClienteBean)
// where the API actually returns an array. We pass the JSON body through untouched, so the
// mismatch costs nothing. Do not "fix" it by validating against the declared schema — that
// would reject every list response.
export async function handle(
  path: string,
  params: SwaggerParam[],
  args: Record<string, unknown>,
) {
  // one catch-all so a bad token (or a dead network) surfaces as isError too,
  // not as an opaque transport failure. Ceiling: it also swallows our own bugs.
  try {
    const token = await getToken();
    const res = await fetch(buildUrl(path, params, args), {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (!res.ok) return fail(`HTTP ${res.status}: ${await res.text()}`);
    return { content: [{ type: "text" as const, text: JSON.stringify(await res.json()) }] };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

// The Xubio spec's GET params use exactly three types across all 52 operations. Verified.
const ZOD_BY_TYPE = {
  string: z.string(),
  integer: z.number().int(),
  boolean: z.boolean(),
} as const;

function toRawShape(params: SwaggerParam[] = []): ZodRawShape {
  // a mutable record, not ZodRawShape — zod 4 declares that one Readonly.
  const shape: Record<string, z.ZodType> = {};
  for (const p of params) {
    const base = ZOD_BY_TYPE[p.type as keyof typeof ZOD_BY_TYPE];
    // throw instead of falling back to z.any(). A 4th type means the vendored
    // swagger.json changed under us; fail loudly at startup, not silently at call time.
    if (!base) throw new Error(`unsupported param type "${p.type}" on "${p.name}"`);
    const described = p.description ? base.describe(p.description) : base;
    shape[p.name] = p.required || p.in === "path" ? described : described.optional();
  }
  return shape;
}

const spec = JSON.parse(readFileSync(new URL("../swagger.json", import.meta.url), "utf8")) as {
  paths: Record<string, { get?: { operationId: string; summary?: string; description?: string; parameters?: SwaggerParam[] } }>;
};

const only = process.env.XUBIO_TOOLS?.split(",").map((s) => s.trim());

// /comprobanteVentaBean and /comprobanteCompraBean paginate via HTTP headers
// (minimalVersion, lastTransactionID, limit) documented only in prose — they are NOT
// swagger parameters, so this generator cannot see them. Ceiling: one un-paginated page
// per call, which is fine until an account is big enough to time out. Upgrade path: a
// per-endpoint header override map passed into the fetch. Add it when that actually happens.
for (const [path, item] of Object.entries(spec.paths)) {
  // GET only. The write paths (/facturar, /solicitarCAE, ...) hit AFIP; v1 is read-only.
  const op = item.get;
  if (!op || (only && !only.includes(op.operationId))) continue;
  server.registerTool(
    op.operationId,
    {
      description: [op.summary, op.description].filter(Boolean).join(" — "),
      // SDK 1.x wants the raw shape object. NOT z.object(shape). Do not "fix" this.
      inputSchema: toRawShape(op.parameters),
    },
    async (args: Record<string, unknown>) => handle(path, op.parameters ?? [], args),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await server.connect(new StdioServerTransport());
}
