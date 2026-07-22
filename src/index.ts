import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "mcp-xubio", version: "0.1.0" });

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
