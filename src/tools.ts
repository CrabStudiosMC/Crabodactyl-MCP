import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Panel, type Request } from "./panel";

export const text = z.string().min(1);
export const id = z.int().positive();
export const identifier = z.string().regex(/^[a-zA-Z0-9_-]+$/);
export const page = { page: id.default(1), per_page: id.max(100).default(25) };
export const confirm = z
  .literal(true)
  .describe("Only set after the user has explicitly requested this operation.");
export const target = text.describe("Exact unique server name, short identifier or UUID from list_servers.");
export const post = (body?: unknown) => ({ method: "POST" as const, body });
export const put = (body: unknown) => ({ method: "PUT" as const, body });
export const del = { method: "DELETE" as const };
export const failure = (error: unknown) => (error instanceof Error ? error.message : "Request failed.");
type Effect = "read" | "write" | "destructive";
type Shape = Record<string, z.ZodType>;
type Args<S extends Shape> = z.output<z.ZodObject<S>>;

export function tools(mcp: McpServer, panel: Panel) {
  function add<S extends Shape>(
    name: string,
    description: string,
    effect: Effect,
    shape: S,
    handle: (args: Args<S>) => Promise<unknown>,
  ) {
    if (panel.config.READ_ONLY && effect !== "read") return;
    const schema = z.strictObject(shape);
    mcp.registerTool<{}, typeof schema>(
      name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: effect === "read",
          destructiveHint: effect === "destructive",
          openWorldHint: true,
        },
      },
      async (args) => {
        try {
          const data = await handle(args as Args<S>);
          const result = { result: data };
          return {
            content: [{ type: "text" as const, text: JSON.stringify(data) }],
            structuredContent: result,
          };
        } catch (error) {
          const message = failure(error).replaceAll(panel.config.PANEL_API_KEY, "[redacted]");
          return { isError: true, content: [{ type: "text" as const, text: message }] };
        }
      },
    );
  }

  function server<S extends Shape>(
    name: string,
    description: string,
    effect: Effect,
    shape: S,
    handle: (api: Request, args: Args<S>) => Promise<unknown>,
  ) {
    add(name, description, effect, { ...shape, server: target }, async (args) => {
      const { server, ...rest } = args as Args<S> & { server: string };
      return handle(await panel.server(server), rest as Args<S>);
    });
  }
  return { panel, add, server };
}
export type Tools = ReturnType<typeof tools>;
