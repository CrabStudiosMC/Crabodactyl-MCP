import { test, expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Panel, settings, type Request } from "../src/panel";
import { createServer } from "../src/server";
import { placeJar } from "../src/modrinth";

test("ambiguous names and restricted identifiers cannot reach server actions", async () => {
  const name = crypto.randomUUID().slice(0, 14);
  const data = Array.from({ length: 3 }, () => {
    const uuid = crypto.randomUUID();
    return { attributes: { uuid, identifier: uuid.slice(0, 8), name } };
  });
  const calls: string[] = [];
  const endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      calls.push(new URL(req.url).pathname);
      return Response.json({ data });
    },
  });
  try {
    const panel = new Panel(
      settings.parse({
        PANEL_URL: endpoint.url.href,
        PANEL_API_KEY: crypto.randomUUID(),
        ALLOWED_SERVERS: data
          .slice(0, 2)
          .map((row) => row.attributes.uuid)
          .join(","),
      }),
    );
    for (const ref of [name, data[2]!.attributes.uuid, data[0]!.attributes.uuid + "x"]) {
      await expect(panel.server(ref)).rejects.toThrow();
    }
    expect(calls).toEqual(Array(3).fill("/api/client"));
    const allowed = data[0]!.attributes;
    await (
      await panel.server(allowed.identifier)
    )("resources");
    expect(calls.at(-1)).toBe("/api/client/servers/elytra/" + allowed.uuid + "/resources");
  } finally {
    endpoint.stop(true);
  }
});

test("read-only discovery and direct invocation both exclude mutations", async () => {
  const panel = new Panel(
    settings.parse({
      PANEL_URL: "https://" + crypto.randomUUID() + ".invalid",
      PANEL_API_KEY: crypto.randomUUID(),
      READ_ONLY: "true",
    }),
  );
  const server = createServer(panel);
  const client = new Client({ name: crypto.randomUUID(), version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  try {
    const { tools } = await client.listTools();
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    expect(tools.some((t) => t.name === "console")).toBe(true);
    for (const name of ["power", "write_file", "upload_file", "send_command", "manage_keys", "share_log"]) {
      expect(tools.some((t) => t.name === name)).toBe(false);
      const response = await client.callTool({ name, arguments: { server: crypto.randomUUID() } });
      expect(response.isError).toBe(true);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

test("a failed JAR replacement puts the previous version back or identifies its recovery path", async () => {
  const source = "/" + crypto.randomUUID(),
    target = "/" + crypto.randomUUID();
  for (const rollbackFailed of [false, true]) {
    const paths = new Set([source, target]);
    const api: Request = async <T>(path: string, opts?: { body?: unknown }) => {
      expect(path).toBe("files/rename");
      const { from, to } = (opts!.body as { files: [{ from: string; to: string }] }).files[0];
      if (from === source || (rollbackFailed && to === target)) throw Error("Transfer failed");
      expect(paths.delete(from)).toBe(true);
      paths.add(to);
      return {} as T;
    };
    await expect(placeJar(api, source, target, true)).rejects.toThrow(
      rollbackFailed ? source + ".previous" : "Transfer failed",
    );
    expect(paths.has(target)).toBe(!rollbackFailed);
    expect(paths.has(source + ".previous")).toBe(rollbackFailed);
  }
});
