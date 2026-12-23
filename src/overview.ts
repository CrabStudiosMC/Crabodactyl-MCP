import { z } from "zod";
import { type Tools, page, text, failure, put, post, confirm, id } from "./tools";
import type { Summary } from "./panel";

export function overview({ add, panel, server }: Tools) {
  add(
    "list_servers",
    "Find your own and shared servers. Use live for a resource snapshot across the page.",
    "read",
    {
      search: text.optional(),
      live: z.boolean().default(false),
      page: id.default(1),
      per_page: id.max(50).default(15),
    },
    async ({ search, live, page, per_page }) => {
      const all = (await panel.servers()).filter(
        (s) =>
          !search || [s.name, s.uuid, s.node].some((v) => v.toLowerCase().includes(search.toLowerCase())),
      );
      const start = (page - 1) * per_page;
      const rows = all.slice(start, start + per_page);
      async function summary(s: Summary) {
        const row = {
          name: s.name,
          id: s.identifier,
          uuid: s.uuid,
          node: s.node,
          owner: s.server_owner,
          suspended: s.is_suspended,
          status: s.status,
          limits: s.limits,
          integrity: s.backup_integrity,
        };
        if (!live || s.is_suspended) return row;
        try {
          const stats = await panel.request<{ attributes: unknown }>(
            "servers/elytra/" + s.uuid + "/resources",
          );
          return { ...row, live: stats.attributes };
        } catch (error) {
          return { ...row, unavailable: failure(error) };
        }
      }
      const servers = [];
      for (let i = 0; i < rows.length; i += 5)
        servers.push(...(await Promise.all(rows.slice(i, i + 5).map(summary))));
      return { servers, page, total: all.length };
    },
  );

  if (!panel.config.ALLOWED_SERVERS) {
    add(
      "order_servers",
      "Save your dashboard order using full UUIDs. An empty list resets the order.",
      "write",
      { order: z.array(z.uuid()).max(10000) },
      async ({ order }) => {
        const known = new Set((await panel.servers()).map((s) => s.uuid));
        if (new Set(order).size !== order.length || order.some((uuid) => !known.has(uuid)))
          throw Error("Use unique UUIDs from list_servers.");
        return panel.request("servers/order", put({ order }));
      },
    );
  }

  server(
    "inspect_server",
    "View server details, permissions, startup, allocations, SFTP and limits. Diagnostics includes resource, backup and schedule state even if one service fails.",
    "read",
    { view: z.enum(["details", "resources", "diagnostics"]).default("details") },
    async (api, { view }) => {
      if (view !== "diagnostics") return api(view === "details" ? "" : "resources");
      const result = await Promise.all(
        ["", "resources", "backups", "schedules", "jobs"].map(async (path) => {
          const key = path || "server";
          try {
            const data = await api(path, {
              query: path === "backups" ? { per_page: 3 } : path === "jobs" ? { active: true } : {},
            });
            return [key, data];
          } catch (error) {
            return [key, { unavailable: failure(error) }];
          }
        }),
      );
      return Object.fromEntries(result);
    },
  );

  server(
    "server_activity",
    "Review recent events with optional event filtering.",
    "read",
    { ...page, event: text.optional() },
    (api, { event, ...paging }) =>
      api("activity", { query: { ...paging, "filter[event]": event, sort: "-timestamp" } }),
  );

  server(
    "power",
    "Start, stop or restart a server. Kill force-stops the process and may lose data.",
    "destructive",
    { signal: z.enum(["start", "stop", "restart", "kill"]) },
    (api, body) => api("power", post(body)),
  );

  server(
    "configure_server",
    "Rename, change startup or Docker image, set one variable, revert a custom image, or reinstall the server.",
    "destructive",
    {
      change: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("rename"), name: text, description: z.string().optional() }),
        z.strictObject({ type: z.literal("variable"), key: text, value: z.string() }),
        z.strictObject({ type: z.literal("startup"), startup: text.max(10000) }),
        z.strictObject({ type: z.literal("image"), docker_image: text }),
        z.strictObject({ type: z.literal("revert_image"), confirm }),
        z.strictObject({ type: z.literal("reinstall"), confirm }),
      ]),
    },
    (api, { change }) => {
      switch (change.type) {
        case "rename":
          return api("settings/rename", post({ name: change.name, description: change.description }));
        case "variable":
          return api("startup/variable", put({ key: change.key, value: change.value }));
        case "startup":
          return api("startup/command", put({ startup: change.startup }));
        case "image":
          return api("settings/docker-image", put({ docker_image: change.docker_image }));
        case "revert_image":
          return api("settings/docker-image/revert", post({ confirm: true }));
        case "reinstall":
          return api("settings/reinstall", post());
      }
    },
  );

  server(
    "startup",
    "List visible variables and Docker images, read the default command, or preview variable substitution.",
    "read",
    {
      view: z.enum(["variables", "default", "preview"]).default("variables"),
      command: text.optional(),
    },
    (api, { view, command }) =>
      view === "preview"
        ? api("startup/command/process", post({ command }))
        : api(view === "default" ? "startup/command/default" : "startup"),
  );

  add(
    "software_catalogue",
    "List nests and eggs. Optionally select a nest by ID.",
    "read",
    { nest_id: id.optional() },
    async ({ nest_id }) => {
      const list = await panel.request<{ data: { attributes: { id: number } }[] }>("nests");
      if (!nest_id) return list;
      const nest = list.data.find((n) => n.attributes.id === nest_id);
      if (!nest) throw Error("Nest unavailable.");
      return nest;
    },
  );
  const egg = { nest_id: id, egg_id: id };
  server(
    "preview_software",
    "Preview an egg change and inspect available images, variables and impact before applying it.",
    "read",
    egg,
    (api, body) => api("settings/egg/preview", post(body)),
  );
  server(
    "change_software",
    "Apply an egg migration, optionally backing up first. Quick mode resets startup to the egg defaults. Wiping deletes files.",
    "destructive",
    {
      ...egg,
      confirm,
      options: z.discriminatedUnion("mode", [
        z.strictObject({ mode: z.literal("quick") }),
        z.strictObject({
          mode: z.literal("migrate"),
          docker_image: text.optional(),
          startup_command: text.max(2048).optional(),
          environment: z.record(text, z.string().max(1024)).optional(),
          should_backup: z.boolean(),
          should_wipe: z.boolean(),
        }),
      ]),
    },
    (api, { egg_id, nest_id, options }) => {
      const { mode, ...fields } = options;
      return mode === "quick"
        ? api("settings/egg", put({ egg_id, nest_id }))
        : api("settings/egg/apply", post({ egg_id, nest_id, ...fields }));
    },
  );
}
