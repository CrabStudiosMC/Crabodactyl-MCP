import { z } from "zod";
import { type Tools, text, post, put, id, confirm } from "./tools";
import { signedRequest, type Item, type Request } from "./panel";

const directory = text.default("/");
const filename = text.regex(/^[^/\\\0]+$/).refine((s) => s !== "." && s !== "..");
const names = z.array(text).min(1);
const maxText = 5 * 1024 * 1024;
export const read = (api: Request, file: string) => api<string>("files/contents", { query: { file } });
export async function write(api: Request, file: string, body: string, mode: "create" | "update" | "upsert") {
  const bytes = Buffer.byteLength(body);
  if (bytes > maxText) throw Error("Use a signed upload for files larger than 5 MiB.");
  await api("files/write", { ...post(body), query: { file, mode } });
  return { file, bytes, mode };
}
export const hash = (api: Request, files: string[]) =>
  api<{ hashes: Record<string, string>; failed: string[] }>("files/hash", post({ files, algorithm: "sha1" }));

export function files({ server }: Tools) {
  server(
    "list_files",
    "Browse a directory with sizes, timestamps and permissions. Filter by name or list folders only.",
    "read",
    {
      directory,
      contains: text.optional(),
      folders_only: z.boolean().default(false),
      offset: z.int().nonnegative().default(0),
      limit: id.max(500).default(100),
    },
    async (api, { directory, contains, folders_only, offset, limit }) => {
      const response = await api<{ data: Item<{ name: string; is_file: boolean }>[] }>("files/list", {
        query: { directory },
      });
      const files = response.data
        .map((v) => v.attributes)
        .filter(
          (f) =>
            (!folders_only || !f.is_file) &&
            (!contains || f.name.toLowerCase().includes(contains.toLowerCase())),
        );
      return { directory, total: files.length, files: files.slice(offset, offset + limit) };
    },
  );
  server(
    "search_files",
    "Search recursively by filename or text content. Content search requires permission to read file contents.",
    "read",
    {
      query: text.max(256).regex(/^[^\0\r\n]+$/),
      mode: z.enum(["name", "content"]).default("name"),
      directory: text.max(4096).startsWith("/").default("/"),
      case_sensitive: z.boolean().default(false),
    },
    (api, query) => api("files/search", { query }),
  );

  server(
    "read_file",
    "Read a range of lines from a text file. Lines start at 1. Use tail for the last lines of a log.",
    "read",
    { file: text, start: id.default(1), lines: id.max(2000).default(250), tail: z.boolean().default(false) },
    async (api, { file, start, lines, tail }) => {
      const raw = await read(api, file);
      if (raw.includes("\0")) throw Error("Binary file. Use download_file.");
      const all = raw.split(/\r?\n/);
      const index = tail ? Math.max(0, all.length - lines) : start - 1;
      const selected = all.slice(index, index + lines).join("\n");
      return {
        file,
        start: index + 1,
        total_lines: all.length,
        content: selected.slice(0, 100000),
        clipped: selected.length > 100000,
      };
    },
  );
  server(
    "edit_file",
    "Replace an exact text fragment, preserving the rest of the file. Fails on a missing or ambiguous match unless replace_all is set. Preview first.",
    "destructive",
    {
      file: text,
      find: text,
      replace: z.string(),
      replace_all: z.boolean().default(false),
      apply: z.boolean().default(false),
    },
    async (api, { file, find, replace, replace_all, apply }) => {
      const before = await read(api, file);
      if (before.includes("\0")) throw Error("Cannot edit binary content.");
      const matches = before.split(find).length - 1;
      if (!replace_all && before.indexOf(find) !== before.lastIndexOf(find))
        throw Error("Multiple matches. Choose a unique fragment or request replace_all.");
      if (!matches) throw Error("The fragment was not found. Re-read the file.");
      if (
        Buffer.byteLength(before) + matches * (Buffer.byteLength(replace) - Buffer.byteLength(find)) >
        maxText
      )
        throw Error("Edited file would exceed 5 MiB.");
      const after = before.replaceAll(find, () => replace);
      if (!apply) return { file, matches, applied: false, before: find, after: replace };
      return { ...(await write(api, file, after, "update")), matches, applied: true };
    },
  );
  server(
    "write_file",
    "Create a new text file or explicitly replace an existing file. Prefer edit_file for targeted edits.",
    "destructive",
    { file: text, contents: z.string(), mode: z.enum(["create", "update", "upsert"]).default("create") },
    (api, { file, contents, mode }) => write(api, file, contents, mode),
  );

  server(
    "organise_files",
    "Create folders, copy a file, move or rename multiple files, archive, extract, or set octal permissions.",
    "destructive",
    {
      action: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("mkdir"), root: directory, name: filename }),
        z.strictObject({ type: z.literal("copy"), location: text }),
        z.strictObject({
          type: z.literal("move"),
          root: directory,
          files: z.array(z.strictObject({ from: text, to: text })).min(1),
        }),
        z.strictObject({ type: z.literal("compress"), root: directory, files: names }),
        z.strictObject({ type: z.literal("extract"), root: directory, file: text }),
        z.strictObject({
          type: z.literal("chmod"),
          root: directory,
          files: z.array(z.strictObject({ file: text, mode: z.string().regex(/^[0-7]{3,4}$/) })).min(1),
        }),
      ]),
    },
    (api, { action }) => {
      const { type, ...body } = action;
      const routes = {
        mkdir: "create-folder",
        copy: "copy",
        move: "rename",
        compress: "compress",
        extract: "decompress",
        chmod: "chmod",
      };
      return api("files/" + routes[type], type === "move" ? put(body) : post(body));
    },
  );
  server(
    "delete_files",
    "Permanently delete the specified files or folders under root.",
    "destructive",
    { root: directory, files: names, confirm },
    (api, { root, files }) => api("files/delete", post({ root, files })),
  );
  server(
    "hash_files",
    "Get SHA-1 file fingerprints for matching installed software and detecting changes.",
    "read",
    { files: names },
    (api, { files }) => hash(api, files),
  );
  server(
    "download_file",
    "Return a temporary signed download link. Treat the URL as private.",
    "read",
    { file: text },
    (api, query) => api("files/download", { query }),
  );
  server(
    "upload_file",
    "Upload base64 data up to 8 MiB, or request a signed multipart URL for larger files. Existing files may be overwritten.",
    "destructive",
    {
      directory,
      upload: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("link") }),
        z.strictObject({ type: z.literal("base64"), filename, data: z.base64().max(11184812) }),
      ]),
    },
    async (api, { directory, upload }) => {
      const signed = await api<Item<{ url: string }>>("files/upload");
      const url = new URL(signed.attributes.url);
      url.searchParams.set("directory", directory);
      if (upload.type === "link") return { method: "POST", url: url.href, multipart_field: "files" };
      const bytes = Buffer.from(upload.data, "base64");
      if (bytes.length > 8388608) throw Error("Use a signed upload for this file.");
      const form = new FormData();
      form.append("files", new Blob([bytes]), upload.filename);
      await signedRequest(url.href, form);
      return { directory, filename: upload.filename, bytes: bytes.length };
    },
  );
  server(
    "pull_file",
    "Have the node download an HTTP(S) file into a server directory. Use foreground to wait for completion.",
    "destructive",
    {
      directory,
      url: z.httpUrl(),
      filename: filename.optional(),
      use_header: z.boolean().default(false),
      foreground: z.boolean().default(false),
    },
    (api, body) => api("files/pull", post(body)),
  );
}
