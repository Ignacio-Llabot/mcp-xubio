import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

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

// one hardcoded tool, deleted in Task 3 when the swagger generator lands.
// It exists only to prove SDK 1.x + ESM + stdio wiring end to end.
server.registerTool(
  "ping",
  {
    description: "health check",
    // SDK 1.x wants the raw shape object. NOT z.object(shape). Do not "fix" this.
    inputSchema: { name: z.string().optional() },
  },
  async ({ name }) => ({ content: [{ type: "text", text: `pong ${name ?? ""}`.trim() }] }),
);

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await server.connect(new StdioServerTransport());
}
