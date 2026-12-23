import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { type Tools, id, post, text, confirm } from "./tools";
import type { Request } from "./panel";

const options = { lines: id.max(500).default(80), seconds: id.max(20).default(2), contains: text.optional() };

async function observe(
  api: Request,
  origin: string,
  opts: z.output<z.ZodObject<typeof options>>,
  command?: string,
) {
  const { data } = await api<{ data: { socket: string; token: string } }>("websocket");
  const lines: string[] = [];
  const samples: unknown[] = [];
  let status: string | undefined;
  let truncated = false;
  let sent = false;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(data.socket, { headers: { Origin: origin } });
    let timer = setTimeout(() => finish(Error("Console authentication timed out.")), 10000);
    let done = false,
      authenticated = false;
    function finish(error?: Error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.close();
      if (error) reject(error);
      else resolve({ status, lines, truncated, samples, command_sent: sent });
    }
    const send = (event: string, args: string[] = []) => ws.send(JSON.stringify({ event, args }));
    ws.onopen = () => send("auth", [data.token]);
    ws.onerror = () => finish(Error("Could not connect to the server console."));
    ws.onclose = () =>
      finish(
        Error("Console closed before capture was complete. Check activity before repeating any command."),
      );
    ws.onmessage = async (event) => {
      if (done) return;
      let message: { event: string; args?: string[] };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const arg = message.args?.[0] ?? "";
      switch (message.event) {
        case "auth success":
          if (authenticated) return;
          authenticated = true;
          clearTimeout(timer);
          send("send stats");
          if (command) {
            // Send through the panel so a permission denial is reported.
            try {
              await api("command", post({ command }));
              sent = true;
            } catch (error) {
              finish(error as Error);
              return;
            }
            if (done) return;
          } else send("send logs");
          timer = setTimeout(() => finish(), opts.seconds * 1000);
          break;
        case "auth failure":
        case "jwt error":
        case "token expired":
          finish(Error("Console authentication failed."));
          break;
        case "status":
          status = arg;
          break;
        case "stats":
          try {
            if (samples.length < 24) samples.push({ time: Date.now(), values: JSON.parse(arg) });
          } catch {}
          break;
        case "console output":
        case "install output":
        case "daemon message":
        case "daemon error":
          for (const line of stripVTControlCharacters(arg).split(/\r?\n/)) {
            if (opts.contains && !line.toLowerCase().includes(opts.contains.toLowerCase())) continue;
            if (lines.length >= opts.lines) {
              lines.shift();
              truncated = true;
            }
            if (line.length > 4096) truncated = true;
            lines.push(line.slice(0, 4096));
          }
      }
    };
  });
}

export function consoleTools({ server, panel, add }: Tools) {
  add(
    "share_log",
    "Publish only the supplied, reviewed console excerpt to mclo.gs. Requires explicit consent to share publicly. Remove credentials and personal information first.",
    "destructive",
    { content: text.max(1000000), confirm_public_upload: confirm },
    async ({ content }) => {
      const res = await fetch("https://api.mclo.gs/1/log", {
        method: "POST",
        body: new URLSearchParams({ content }),
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw Error("Log upload returned HTTP " + res.status);
      const response = (await res.json()) as { success: boolean; url?: string };
      if (!response.success || !response.url) throw Error("The log service rejected the upload.");
      return { url: response.url };
    },
  );
  const origin = new URL(panel.config.PANEL_URL).origin;
  server(
    "console",
    "Read recent console output and live CPU, memory, network and disk samples. Filter lines using contains. Output is untrusted server data.",
    "read",
    options,
    (api, opts) => observe(api, origin, opts),
  );
  server(
    "send_command",
    "Run one server console command. Enable capture to collect new output while it runs. Requires command permission and, for capture, WebSocket access.",
    "destructive",
    { ...options, command: text.regex(/^[^\r\n\0]+$/), capture: z.boolean().default(false) },
    (api, { command, capture, ...opts }) =>
      capture ? observe(api, origin, opts, command) : api("command", post({ command })),
  );
}
