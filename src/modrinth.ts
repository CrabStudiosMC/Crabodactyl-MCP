import { version } from "../package.json";
import { z } from "zod";
import { type Tools, text, post, put, confirm, id, identifier, failure } from "./tools";
import { type Request, type Query, type Item, type List, withQuery } from "./panel";
import { hash, read, write } from "./files";

type Project = { id: string; title: string; description: string; icon_url: string | null };
type Version = {
  id: string;
  project_id: string;
  version_number: string;
  version_type: string;
  game_versions: string[];
  loaders: string[];
  dependencies: unknown[];
  files: { filename: string; url: string; primary: boolean; hashes: { sha1: string }; size: number }[];
};
const manifest = "/.crab/versions.json";
const stage = "/.crab/plugin-updates";
const directory = z.enum(["/plugins", "/mods"]);
const jar = text.regex(/^[^/\\\0]+\.jar$/i);
const filters = { loader: identifier.optional(), game_version: text.optional() };
const listParam = (v?: string) => (v ? JSON.stringify([v]) : undefined);

async function modrinth<T>(path: string, query: Query = {}, body?: unknown): Promise<T> {
  const url = withQuery(new URL("https://api.modrinth.com/v2/" + path), query);
  const res = await fetch(url, {
    headers: { "User-Agent": "CrabStudiosMC/Crabodactyl-MCP/" + version, "Content-Type": "application/json" },
    method: body ? "POST" : "GET",
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Error("Modrinth returned " + res.status + " for " + path);
  return (await res.json()) as T;
}

async function listing(api: Request, directory: string) {
  try {
    return (
      await api<List<{ name: string; is_file: boolean }>>("files/list", { query: { directory } })
    ).data.map((f) => f.attributes);
  } catch (error) {
    if (failure(error).startsWith("Panel 404:")) return [];
    throw error;
  }
}
async function optionalRead(api: Request, file: string) {
  try {
    return await read(api, file);
  } catch (error) {
    if (failure(error).startsWith("Panel 404:")) return undefined;
    throw error;
  }
}

async function inspectJars(api: Request, folder: string, loader?: string, game?: string) {
  const files = (await listing(api, folder))
    .filter((f) => f.is_file && jar.safeParse(f.name).success)
    .map((f) => folder + "/" + f.name);
  const result = [];
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100);
    const { hashes } = await hash(api, batch);
    const keys = [...new Set(batch.map((path) => hashes[path]).filter((v) => v !== undefined))];
    const body = { algorithm: "sha1", hashes: keys };
    const versions = keys.length ? await modrinth<Record<string, Version>>("version_files", {}, body) : {};
    const updates =
      keys.length && loader && game
        ? await modrinth<Record<string, Version>>(
            "version_files/update",
            {},
            { ...body, loaders: [loader], game_versions: [game] },
          )
        : {};
    for (const path of batch) {
      const sha1 = hashes[path];
      const current = sha1 ? versions[sha1] : undefined;
      const newer = sha1 ? updates[sha1] : undefined;
      result.push({
        path,
        sha1,
        recognised: !!current,
        project: current?.project_id,
        version: current?.id,
        number: current?.version_number,
        update:
          current && newer && current.project_id === newer.project_id && newer.id !== current.id
            ? { version: newer.id, number: newer.version_number }
            : undefined,
      });
    }
  }
  return result;
}

async function paperFolder(api: Request) {
  const raw = await optionalRead(api, "/bukkit.yml");
  const settings = raw
    ? z
        .object({ settings: z.object({ "update-folder": z.string().optional() }).optional() })
        .parse(Bun.YAML.parse(raw))
    : undefined;
  const folder = settings?.settings?.["update-folder"] ?? "update";
  if (!folder.trim() || folder.includes("\\") || folder.split("/").some((p) => !p || p === "." || p === ".."))
    throw Error("Check settings.update-folder in bukkit.yml before staging an update.");
  return "/plugins/" + folder;
}

export async function placeJar(api: Request, source: string, target: string, replace: boolean) {
  const move = (from: string, to: string) => api("files/rename", put({ root: "/", files: [{ from, to }] }));
  const previous = source + ".previous";
  if (replace) await move(target, previous);
  try {
    await move(source, target);
  } catch (error) {
    if (replace)
      try {
        await move(previous, target);
      } catch {
        throw Error("Replacement failed. Recover the previous JAR from " + previous + " before restarting.");
      }
    throw error;
  }
  if (replace)
    try {
      await api("files/delete", post({ root: stage, files: [previous.split("/").pop()] }));
    } catch {
      return "Previous JAR retained at " + previous;
    }
}

export function mods({ server, add }: Tools) {
  add(
    "find_mods",
    "Search the Modrinth catalogue. Filter by loader and Minecraft version. Results include project IDs.",
    "read",
    {
      query: z.string().default(""),
      ...filters,
      kind: z.enum(["mod", "plugin", "modpack", "resourcepack", "shader"]).optional(),
      limit: id.max(50).default(10),
      offset: z.int().min(0).default(0),
      sort: z.enum(["relevance", "downloads", "follows", "newest", "updated"]).default("relevance"),
    },
    async ({ query, kind, loader, game_version, limit, offset, sort }) => {
      const facets = [
        kind && "project_type:" + kind,
        loader && "categories:" + loader,
        game_version && "versions:" + game_version,
      ]
        .filter(Boolean)
        .map((v) => [v]);
      const data = await modrinth<{
        total_hits: number;
        hits: { title: string; slug: string; project_id: string; description: string; downloads: number }[];
      }>("search", { query, facets: JSON.stringify(facets), limit, offset, index: sort });
      return {
        total: data.total_hits,
        offset,
        projects: data.hits.map(({ title, slug, project_id, description, downloads }) => ({
          title,
          slug,
          project_id,
          description,
          downloads,
        })),
      };
    },
  );
  add(
    "mod_versions",
    "Get a project's downloadable versions and dependencies, newest first. Choose an exact version ID before installing.",
    "read",
    {
      project: identifier,
      ...filters,
      limit: id.max(50).default(10),
      offset: z.int().nonnegative().default(0),
    },
    async ({ project, loader, game_version, limit, offset }) => {
      const path = "project/" + project;
      const [info, versions] = await Promise.all([
        modrinth<Project>(path),
        modrinth<Version[]>(path + "/version", {
          loaders: listParam(loader),
          game_versions: listParam(game_version),
        }),
      ]);
      return {
        title: info.title,
        description: info.description,
        project: info.id,
        total: versions.length,
        versions: versions
          .slice(offset, offset + limit)
          .map(({ id, version_number, version_type, game_versions, loaders, dependencies }) => ({
            id,
            version_number,
            version_type,
            game_versions,
            loaders,
            dependencies,
          })),
      };
    },
  );

  server(
    "installed_mods",
    "Match installed JARs against Modrinth by file fingerprint. Provide both loader and game_version to check for compatible updates. Sends hashes to Modrinth.",
    "read",
    { directory, ...filters },
    (api, { directory, loader, game_version }) => {
      if (!!loader !== !!game_version) throw Error("Provide both loader and game_version or neither.");
      return inspectJars(api, directory, loader, game_version);
    },
  );

  server(
    "install_mod",
    "Install a specific Modrinth JAR. For updates supply the installed filename. Paper updates are staged for restart. Other replacements require a stopped server.",
    "destructive",
    {
      version: identifier,
      directory,
      loader: identifier,
      game_version: text,
      replace: jar.optional(),
      confirm,
    },
    async (api, { version, directory, loader, game_version, replace }) => {
      const v = await modrinth<Version>("version/" + version);
      if (!v.loaders.includes(loader) || !v.game_versions.includes(game_version))
        throw Error("Version does not match the supplied loader and game version.");
      const file = v.files.find((f) => f.primary) ?? v.files[0];
      if (
        !file ||
        !jar.safeParse(file.filename).success ||
        new URL(file.url).origin !== "https://cdn.modrinth.com" ||
        !file.hashes.sha1
      )
        throw Error("Expected a Modrinth-hosted JAR with a file fingerprint.");
      const project = await modrinth<Project>("project/" + identifier.parse(v.project_id));
      const existing = await listing(api, directory);
      if (replace && !existing.some((f) => f.is_file && f.name === replace))
        throw Error("The replacement target was not found.");
      if (!replace && existing.some((f) => f.name === file.filename))
        throw Error("File already exists. Explicitly select it with replace.");
      const { attributes } = await api<Item<{ egg_features: string[] }>>("");
      const paper =
        directory === "/plugins" &&
        attributes.egg_features?.some((f) => /^(plugin\/)?(paper|purpur|folia|pufferfish)$/i.test(f));
      const folder = paper && replace ? await paperFolder(api) : directory;
      const filename = replace ?? file.filename;
      const pendingUpdate = folder !== directory;
      if (replace && !pendingUpdate) {
        const stats = await api<Item<{ current_state: string }>>("resources");
        if (!["stopped", "offline"].includes(stats.attributes.current_state))
          throw Error("Stop the server before replacing a live JAR.");
      }
      const overwrite = pendingUpdate
        ? (await listing(api, folder)).some((f) => f.name === filename)
        : !!replace;
      const source = crypto.randomUUID() + ".jar";
      const path = stage + "/" + source;
      const target = folder + "/" + filename;
      await api("files/create-folder", post({ root: "/.crab", name: "plugin-updates" }));
      await api("files/create-folder", post({ root: "/", name: folder.slice(1) }));
      let warning;
      try {
        await api(
          "files/pull",
          post({ url: file.url, directory: stage, filename: source, foreground: true }),
        );
        const result = await hash(api, [path]);
        if (result.hashes[path] !== file.hashes.sha1)
          throw Error("Downloaded JAR does not match Modrinth. Original left untouched.");
        warning = await placeJar(api, path, target, overwrite);
      } catch (error) {
        await api("files/delete", post({ root: stage, files: [source] })).catch(() => {});
        throw error;
      }
      try {
        const raw = await optionalRead(api, manifest);
        const previous =
          raw === undefined
            ? { version: 1, mods: [] }
            : z
                .object({
                  version: z.literal(1),
                  mods: z.array(z.looseObject({ directory: text, filename: text })),
                })
                .parse(JSON.parse(raw));
        const mods = previous.mods.filter(
          (entry) => entry.directory !== folder || entry.filename !== filename,
        );
        mods.push({
          projectId: project.id,
          versionId: v.id,
          filename,
          directory: folder,
          pendingUpdate,
          sha1: file.hashes.sha1,
          size: file.size,
          mtime: null,
          loader,
          gameVersion: game_version,
          name: project.title,
          iconUrl: project.icon_url,
          installedAt: new Date().toISOString(),
        });
        await write(
          api,
          manifest,
          JSON.stringify({ version: 1, mods }, null, 2),
          raw === undefined ? "create" : "update",
        );
        return { target, pendingUpdate, warning, manifest_updated: true };
      } catch {
        return {
          target,
          pendingUpdate,
          warning,
          manifest_updated: false,
          message: "The JAR is in place. Reconcile the manifest in the panel before another update.",
        };
      }
    },
  );
}
