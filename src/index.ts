import { timingSafeEqual } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Panel, settings } from "./panel";
import { createServer } from "./server";

const parsed = settings.safeParse(process.env);
if (!parsed.success) {
  console.error("Check MCP configuration:", parsed.error.issues.map((i) => i.path.join(".")).join(", "));
  process.exit(1);
}
const config = parsed.data;
const panel = new Panel(config);
const maxRequestBodySize = 16 * 1024 * 1024;
if (config.MCP_TRANSPORT === "stdio") {
  await createServer(panel).connect(
    new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: maxRequestBodySize }),
  );
} else {
  if (!config.MCP_TOKEN || config.MCP_TOKEN === config.PANEL_API_KEY)
    throw Error("Set MCP_TOKEN to an independent random secret (32+ characters).");
  const expected = Buffer.from("Bearer " + config.MCP_TOKEN);
  const http = Bun.serve({
    hostname: config.MCP_HOST,
    port: config.MCP_PORT,
    maxRequestBodySize,
    idleTimeout: 90,
    async fetch(request, listener) {
      if (new URL(request.url).pathname !== "/mcp") return new Response(null, { status: 404 });
      if (request.headers.has("origin")) return new Response(null, { status: 403 });
      const auth = Buffer.from(request.headers.get("authorization") ?? "");
      if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
        return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      listener.timeout(request, 0);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize,
      });
      const server = createServer(panel);
      try {
        await server.connect(transport);
        return await transport.handleRequest(request);
      } finally {
        await server.close();
      }
    },
    error() {
      return new Response("MCP request failed", { status: 500 });
    },
  });
  console.error("Crabodactyl MCP listening at " + http.url + "mcp");
}
