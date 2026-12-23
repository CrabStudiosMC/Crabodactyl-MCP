import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { version } from "../package.json";

const client = new Client({ name: crypto.randomUUID(), version });
const transport = new StdioClientTransport({
  command: "docker",
  args: [
    "run",
    "--rm",
    "-i",
    "--network=none",
    "-e",
    "PANEL_URL=https://" + crypto.randomUUID() + ".invalid",
    "-e",
    "PANEL_API_KEY=" + crypto.randomUUID(),
    "crabodactyl-mcp:check",
  ],
});

try {
  await client.connect(transport);
  assert.equal(client.getServerVersion()?.version, version);
  const { tools } = await client.listTools();
  for (const name of ["list_servers", "edit_file", "browse_backup", "power"]) {
    assert(
      tools.some((tool) => tool.name === name),
      "Missing tool " + name,
    );
  }
  console.log("Verified " + tools.length + " tools in " + version);
} finally {
  await client.close();
}
