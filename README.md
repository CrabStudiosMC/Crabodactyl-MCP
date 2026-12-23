# Crabodactyl MCP

Control your own and shared servers from an MCP client. The server uses Bun, TypeScript and the Crabodactyl client API. It never calls the admin or application API.

## Connect

Create a client API key under **Account → API Credentials**. Use a dedicated non-admin user with the permissions you want the assistant to have. Keep the key in your MCP client's secret store or a private `.env` in this directory.

## Install a release

Use [the latest GitHub release](https://github.com/CrabStudiosMC/Crabodactyl-MCP/releases/latest) to download `crabodactyl-mcp.js` and `SHA256SUMS`. Run `sha256sum -c SHA256SUMS` in the download directory, then start the bundle with `bun crabodactyl-mcp.js`. It reads the same environment variables as the source build.

### Docker

For stdio, set the MCP client command to `docker` with the arguments below. Keep your private environment file outside the image.

```sh
docker run --rm -i --env-file /absolute/path/to/.env ghcr.io/crabstudiosmc/crabodactyl-mcp:latest
```

For private HTTP, set a separate `MCP_TOKEN` in that file. The image listens on all container interfaces in HTTP mode. Publish the port on host loopback only and keep the container away from untrusted networks.

```sh
docker run --rm --env-file /absolute/path/to/.env -e MCP_TRANSPORT=http \
  -p 127.0.0.1:8787:8787 ghcr.io/crabstudiosmc/crabodactyl-mcp:latest
```

## Run from source

```sh
bun install --frozen-lockfile
bun run build
cp -n .env.example .env
chmod 600 .env
```

Set `PANEL_URL` to your panel's base URL without `/api`, and `PANEL_API_KEY` to the full client key. Use HTTPS for remote panels. For an initial inspection, set `READ_ONLY=true`.

### Local stdio

Use the bundled entry point with Bun. Replace the directory below with the absolute project path. The client launches the process and communicates over stdin and stdout.

```json
{
  "mcpServers": {
    "crabodactyl": {
      "command": "bun",
      "args": ["--cwd", "/absolute/path/to/Crabodactyl-MCP", "dist/crabodactyl-mcp.js"]
    }
  }
}
```

Run `bun run build` to refresh the bundle after source changes. Alternatively, use `src/index.ts` with installed dependencies.

### Private Streamable HTTP

Set `MCP_TRANSPORT=http` and `MCP_TOKEN` to a separate random secret of at least 32 characters. You can generate one with `openssl rand -hex 32`. Run `bun start`. Connect a native MCP client to `http://127.0.0.1:8787/mcp` using `Authorization: Bearer <MCP_TOKEN>`. Set `MCP_PORT` to change the port.

This is a single-account local service. Every caller with the MCP token acts as the same configured panel user. Outside Docker it defaults to loopback. It rejects browser origins and accepts stateless POST requests. Keep it private.

## Using the tools

Start with `list_servers`. Use an exact unique name, short ID or full UUID. Ambiguous matches fail before any change. Use a UUID for a multi-step operation.

| Task | How to do it |
| --- | --- |
| Check the fleet | Set `live` on `list_servers`. Use `inspect_server` with `view: diagnostics` for limits, jobs, backups, schedules and current usage. |
| Troubleshoot | Filter `console` by text, sample live stats or capture output with `send_command`. Output during capture may include unrelated events. `share_log` publishes only supplied text to mclo.gs and requires explicit approval. |
| Manage files | Search names or contents with `search_files`. Preview a literal replacement with `edit_file`, then set `apply` to save. Use `organise_files` for moves, permissions and archives. Upload binary data or request a signed URL. |
| Recover a world | Choose a UUID with `backups`, browse the snapshot with `browse_backup`, then pass selected paths to `download_backup`. Omit paths to get the entire archive. Large selections return form POST instructions. |
| Maintain backups | Create, rename, lock, restore, prune, check integrity or delete snapshots. Track returned jobs with `background_work`. |
| Run automation | Use `save_schedule` with five cron fields. New schedules start paused. Add or reorder tasks with `manage_schedule` and inspect run history with `schedules`. |
| Change software | Select a nest and egg with `software_catalogue`, then use `preview_software` before `change_software`. Configure images, startup, variables and reinstall with `configure_server`. |
| Maintain mods and plugins | Search Modrinth, choose a version, scan installed JARs and check updates. `installed_mods` sends file fingerprints to Modrinth. `install_mod` verifies a downloaded JAR before replacement and records it in `/.crab/versions.json`. Paper replacements are staged for restart. |
| Manage access | Manage server databases, allocations and subusers. Review account activity, API and SSH keys, email, password and two-factor settings. `account` with `view: browser_links` returns links for passkeys and signed-in devices, which require a browser session. |

## Boundaries

- `READ_ONLY=true` removes mutating tools, including command execution, upload links, key creation and log sharing. Read access can still expose sensitive file content, URLs and credentials.
- `ALLOWED_SERVERS` takes comma-separated UUIDs or short IDs. This filters server tools and disables dashboard reordering. Account tools retain account-wide scope. For isolation, limit the user's actual server memberships.
- Keep client approval prompts enabled for changes. Confirmation fields describe user intent and cannot independently verify consent. Avoid sending credentials through chat. Use the panel directly for sensitive actions if the client records tool calls.
- Console access, signed uploads and snapshot browsing require a network path to the node address advertised by the panel. Treat signed links as private.
- File edits read the current text before writing. The panel has no atomic compare-and-swap operation. Avoid simultaneous edits. Check the panel before repeating a timed-out write.

## Development

Run `bun run check`, `bun test` and `bun run build`. Tests use synthetic data and require no live account.

## Publishing

Pull requests run the dependency audit, type checks, tests, bundle build and Docker handshake. A green push to `main` publishes `canary` and a commit-specific image. To release, merge the version bump in `package.json` through a PR and push the matching signed `vX.Y.Z` tag on that commit. CI checks the tag and main ancestry, publishes the versioned and `latest` Linux images for AMD64 and ARM64, then attaches the verified bundle and checksum to a GitHub release.
