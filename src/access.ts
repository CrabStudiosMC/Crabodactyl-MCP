import { z } from "zod";
import { type Tools, confirm, id, identifier, text, page, del, post, put } from "./tools";
import type { Item } from "./panel";

export function access({ add, panel, server }: Tools) {
  add(
    "account",
    "Read your profile, panel version, available subuser permissions, activity, API key metadata or SSH keys. Use browser_links for passkeys and signed-in devices.",
    "read",
    {
      view: z
        .enum(["profile", "version", "permissions", "activity", "api_keys", "ssh_keys", "browser_links"])
        .default("profile"),
      ...page,
      event: text.optional(),
    },
    ({ view, event, ...paging }) => {
      if (view === "browser_links")
        return Promise.resolve({
          passkeys: panel.config.PANEL_URL + "/account",
          devices: panel.config.PANEL_URL + "/account/devices",
          requires_browser_session: true,
        });
      const path = {
        profile: "account",
        version: "version",
        permissions: "permissions",
        activity: "account/activity",
        api_keys: "account/api-keys",
        ssh_keys: "account/ssh-keys",
      }[view];
      return panel.request(path, {
        query: view === "activity" ? { ...paging, "filter[event]": event, sort: "-timestamp" } : {},
      });
    },
  );
  add(
    "manage_keys",
    "Add or revoke SSH public keys and client API keys. New API credentials are shown once. Keep the response private.",
    "destructive",
    {
      action: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("add_ssh"), name: text, public_key: text }),
        z.strictObject({ type: z.literal("remove_ssh"), fingerprint: text }),
        z.strictObject({
          type: z.literal("create_api"),
          description: text,
          allowed_ips: z.array(text).max(50).default([]),
        }),
        z.strictObject({ type: z.literal("remove_api"), identifier }),
      ]),
      confirm,
    },
    async ({ action }) => {
      switch (action.type) {
        case "add_ssh":
          return panel.request(
            "account/ssh-keys",
            post({ name: action.name, public_key: action.public_key }),
          );
        case "remove_ssh":
          return panel.request("account/ssh-keys/remove", post({ fingerprint: action.fingerprint }));
        case "remove_api":
          return panel.request("account/api-keys/" + action.identifier, del);
        case "create_api": {
          const key = await panel.request<Item<{ identifier: string }> & { meta: { secret_token: string } }>(
            "account/api-keys",
            post({ description: action.description, allowed_ips: action.allowed_ips }),
          );
          return {
            identifier: key.attributes.identifier,
            api_key: key.attributes.identifier + key.meta.secret_token,
          };
        }
      }
    },
  );
  add(
    "account_security",
    "Change login details or manage two-factor authentication. Outputs can include sensitive enrolment and recovery codes. Prefer the browser for entering passwords.",
    "destructive",
    {
      action: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("email"), email: z.email(), password: text }),
        z.strictObject({ type: z.literal("password"), current_password: text, new_password: text.min(8) }),
        z.strictObject({ type: z.literal("start_2fa") }),
        z.strictObject({ type: z.literal("enable_2fa"), code: z.string().regex(/^\d{6}$/), password: text }),
        z.strictObject({ type: z.literal("disable_2fa"), password: text }),
      ]),
      confirm,
    },
    ({ action }) => {
      switch (action.type) {
        case "email":
          return panel.request("account/email", put({ email: action.email, password: action.password }));
        case "password":
          return panel.request(
            "account/password",
            put({
              current_password: action.current_password,
              password: action.new_password,
              password_confirmation: action.new_password,
            }),
          );
        case "start_2fa":
          return panel.request("account/two-factor");
        case "enable_2fa":
          return panel.request("account/two-factor", post({ code: action.code, password: action.password }));
        case "disable_2fa":
          return panel.request("account/two-factor/disable", post({ password: action.password }));
      }
    },
  );

  server(
    "server_access",
    "List users and permissions or inspect a single subuser by UUID.",
    "read",
    { user: z.uuid().optional() },
    (api, { user }) => api(user ? "users/" + user : "users"),
  );
  const permissions = z
    .array(text.refine((p) => !p.startsWith("admin."), "Only client permissions are allowed."))
    .min(1);
  server(
    "manage_access",
    "Invite a subuser, replace their entire permission set or revoke access. See account permissions for available keys.",
    "destructive",
    {
      action: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("invite"), email: z.email(), permissions }),
        z.strictObject({ type: z.literal("replace"), user: z.uuid(), permissions }),
        z.strictObject({ type: z.literal("remove"), user: z.uuid() }),
      ]),
      confirm,
    },
    (api, { action }) => {
      if (action.type === "invite")
        return api("users", post({ email: action.email, permissions: action.permissions }));
      return api(
        "users/" + action.user,
        action.type === "remove" ? del : post({ permissions: action.permissions }),
      );
    },
  );
  server(
    "allocations",
    "List network addresses, ports, notes and the primary allocation.",
    "read",
    {},
    (api) => api("network/allocations"),
  );
  server(
    "manage_allocation",
    "Request a port, change the primary allocation, set notes or release a port.",
    "destructive",
    {
      action: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("allocate") }),
        z.strictObject({ type: z.literal("primary"), id }),
        z.strictObject({ type: z.literal("notes"), id, notes: z.string() }),
        z.strictObject({ type: z.literal("release"), id, confirm }),
      ]),
    },
    (api, { action }) => {
      const base = "network/allocations";
      switch (action.type) {
        case "allocate":
          return api(base, post());
        case "notes":
          return api(base + "/" + action.id, post({ notes: action.notes }));
        case "primary":
          return api(base + "/" + action.id + "/primary", post());
        case "release":
          return api(base + "/" + action.id, del);
      }
    },
  );

  server(
    "databases",
    "List server databases or discover eligible engines. Passwords require explicit opt-in and panel permission.",
    "read",
    { drivers: z.boolean().default(false), include_passwords: z.boolean().default(false) },
    (api, { drivers, include_passwords }) =>
      drivers
        ? api("databases/eligible-drivers")
        : api("databases", { query: { include: include_passwords ? "password" : undefined } }),
  );
  server(
    "manage_database",
    "Create a MySQL/MariaDB or PostgreSQL database, rotate credentials or permanently delete a database. Creation and rotation return credentials.",
    "destructive",
    {
      action: z.discriminatedUnion("type", [
        z.strictObject({
          type: z.literal("create"),
          database: text
            .min(3)
            .max(48)
            .regex(/^[\w-]+$/),
          driver: z.enum(["mysql", "pgsql"]).optional(),
          remote: text,
        }),
        z.strictObject({ type: z.literal("rotate"), id: identifier, confirm }),
        z.strictObject({ type: z.literal("delete"), id: identifier, confirm }),
      ]),
    },
    (api, { action }) => {
      if (action.type === "create")
        return api(
          "databases",
          post({ database: action.database, remote: action.remote, driver: action.driver }),
        );
      return action.type === "rotate"
        ? api("databases/" + action.id + "/rotate-password", post())
        : api("databases/" + action.id, del);
    },
  );
}
