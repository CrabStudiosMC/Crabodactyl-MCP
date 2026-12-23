import { z } from "zod";
import { type Tools, confirm, del, id, identifier, post, text } from "./tools";
import { signedRequest, type Item } from "./panel";

const backup = z.uuid();
export function backups({ server }: Tools) {
  server(
    "backups",
    "List snapshots with storage and prune status, or inspect one snapshot by UUID.",
    "read",
    { backup: backup.optional(), page: id.default(1), per_page: id.max(50).default(20) },
    (api, { backup, ...query }) => (backup ? api("backups/" + backup) : api("backups", { query })),
  );
  server(
    "browse_backup",
    "Browse a Rustic snapshot without restoring it. Omit path for the root. Use paths from this listing with download_backup.",
    "read",
    { backup, path: z.string().max(2048).default("") },
    async (api, { backup, path }) => {
      const { attributes } = await api<Item<{ url: string }>>("backups/" + backup + "/download/files", {
        query: { path },
      });
      const response = await signedRequest(attributes.url);
      const files = (await response.json()) as { name: string; type: string; size: number }[];
      return {
        path,
        files: files.map((f) => ({
          ...f,
          path: [path.replace(/\/$/, ""), f.name].filter(Boolean).join("/"),
        })),
      };
    },
  );
  server(
    "download_backup",
    "Get a private temporary download link. Omit paths for a full archive or select up to 100 files and folders from a Rustic snapshot.",
    "read",
    { backup, paths: z.array(text.max(2048)).min(1).max(100).optional() },
    async (api, { backup, paths }) => {
      const route = "backups/" + backup + "/download";
      const {
        attributes: { url },
      } = await api<Item<{ url: string }>>(paths ? route + "/files" : route, paths ? post({ paths }) : {});
      if (!paths || url.length <= 7000) return { method: "GET", url };
      // Long selections can exceed proxy URL limits. Elytra also accepts the signed token as a form field.
      const link = new URL(url);
      const token = link.searchParams.get("token");
      if (!token) throw Error("Missing node download token.");
      return {
        method: "POST",
        url: link.origin + link.pathname,
        form: { token },
        content_type: "application/x-www-form-urlencoded",
        paths,
      };
    },
  );

  server(
    "create_backup",
    "Start a snapshot. Use background_work with the returned job ID to check completion.",
    "write",
    {
      name: text.max(191).optional(),
      ignored: z.string().optional().describe("Newline-separated ignore patterns"),
      is_locked: z.boolean().default(false),
    },
    (api, body) => api("backups", post(body)),
  );
  server(
    "manage_backup",
    "Rename a snapshot or toggle its protection against deletion. Check current lock state before toggling.",
    "write",
    {
      backup,
      action: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("rename"), name: text.max(191) }),
        z.strictObject({ type: z.literal("toggle_lock") }),
      ]),
    },
    (api, { backup, action }) =>
      action.type === "rename"
        ? api("backups/" + backup + "/rename", post({ name: action.name }))
        : api("backups/" + backup + "/lock", post()),
  );
  server(
    "restore_backup",
    "Overwrite live server files with a backup. Clear the directory first only when explicitly requested.",
    "destructive",
    { backup, truncate_directory: z.boolean(), confirm },
    (api, { backup, truncate_directory }) =>
      api("backups/" + backup + "/restore", post({ truncate_directory })),
  );
  server(
    "delete_backups",
    "Permanently delete specific backups or the entire backup repository. The all action cannot be undone.",
    "destructive",
    {
      selection: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("selected"), uuids: z.array(backup).min(1).max(50) }),
        z.strictObject({ type: z.literal("all"), confirm_delete_everything: confirm }),
      ]),
      confirm,
    },
    (api, { selection }) => {
      if (selection.type === "all") return api("backups/delete-all", del);
      const ids = [...new Set(selection.uuids)];
      return ids.length === 1
        ? api("backups/" + ids[0], del)
        : api("backups/bulk-delete", post({ backup_uuids: ids }));
    },
  );
  server(
    "check_backups",
    "Check Rustic repository integrity. Quick checks indexes, spot samples 5% and full reads all data.",
    "write",
    { depth: z.enum(["quick", "spot", "full"]).default("quick") },
    (api, { depth }) =>
      api(
        "backups/integrity-check",
        post({ mode: { quick: "index", spot: "subset-5", full: "full" }[depth] }),
      ),
  );
  server(
    "prune_backups",
    "Reclaim unreferenced Rustic data. Omit adapter to use the server default.",
    "destructive",
    { adapter: z.enum(["rustic_local", "rustic_s3"]).optional(), confirm },
    (api, { adapter }) => api("backups/prune", post({ adapter })),
  );
  server(
    "background_work",
    "Follow a backup job or a software operation. Omit ID to list. Filters apply only to job lists.",
    "read",
    {
      kind: z.enum(["jobs", "operations"]).default("jobs"),
      id: identifier.optional(),
      type: text.optional(),
      active: z.boolean().optional(),
      status: text.optional(),
    },
    (api, { kind, id, ...query }) =>
      id ? api(kind + "/" + id) : api(kind, { query: kind === "jobs" ? query : {} }),
  );
  server(
    "cancel_job",
    "Cancel a pending or running background job.",
    "destructive",
    { job_id: identifier },
    (api, { job_id }) => api("jobs/" + job_id, del),
  );
}
