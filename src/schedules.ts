import { z } from "zod";
import { type Tools, confirm, del, id, page, post, text } from "./tools";
import type { Item } from "./panel";

const cron = text
  .trim()
  .regex(/^\S+(?:\s+\S+){4}$/)
  .describe("Five cron fields: minute hour day-of-month month day-of-week");
const schedule = { name: text.max(191), cron, only_when_online: z.boolean(), is_active: z.boolean() };
const task = { time_offset: z.int().min(0).max(900), continue_on_failure: z.boolean() };
const job = z.discriminatedUnion("action", [
  z.strictObject({ ...task, action: z.literal("command"), payload: text }),
  z.strictObject({
    ...task,
    action: z.literal("power"),
    payload: z.enum(["start", "stop", "restart", "kill"]),
  }),
  z.strictObject({ ...task, action: z.literal("backup"), payload: z.string().default("") }),
]);
type Schedule = { name: string; only_when_online: boolean; is_active: boolean; cron: Record<string, string> };

export function schedules({ server }: Tools) {
  server(
    "schedules",
    "List schedules with tasks, view one by ID, or get paginated run history for a schedule.",
    "read",
    {
      schedule: id.optional(),
      history: z.boolean().default(false),
      ...page,
    },
    (api, { schedule, history, ...query }) => {
      if (history && !schedule) throw Error("Provide a schedule ID for run history.");
      return api(schedule ? "schedules/" + schedule + (history ? "/runs" : "") : "schedules", {
        query: history ? query : {},
      });
    },
  );
  server(
    "save_schedule",
    "Create a cron schedule, or change only supplied fields on an existing one. New schedules require name and cron and start paused by default.",
    "write",
    { schedule: id.optional(), ...z.object(schedule).partial().shape },
    async (api, { schedule, name, cron, is_active, only_when_online }) => {
      const path = schedule ? "schedules/" + schedule : "schedules";
      const current = schedule ? (await api<Item<Schedule>>(path)).attributes : undefined;
      if (!current && (!name || !cron)) throw Error("New schedules require name and cron.");
      let fields = current?.cron;
      if (cron) {
        const [minute, hour, day_of_month, month, day_of_week] = cron.split(/\s+/);
        fields = {
          minute: minute!,
          hour: hour!,
          day_of_month: day_of_month!,
          month: month!,
          day_of_week: day_of_week!,
        };
      }
      return api(
        path,
        post({
          ...fields,
          name: name ?? current?.name,
          is_active: is_active ?? current?.is_active ?? false,
          only_when_online: only_when_online ?? current?.only_when_online ?? false,
        }),
      );
    },
  );
  server(
    "manage_schedule",
    "Run now, delete a schedule, add or replace a task, remove one or reorder tasks by ID. Task offsets are in seconds.",
    "destructive",
    {
      schedule: id,
      change: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("run"), confirm }),
        z.strictObject({ type: z.literal("delete"), confirm }),
        z.strictObject({ type: z.literal("save_task"), task_id: id.optional(), task: job }),
        z.strictObject({ type: z.literal("remove_task"), task_id: id, confirm }),
        z.strictObject({ type: z.literal("reorder"), order: z.array(id).min(1) }),
      ]),
    },
    (api, { schedule, change }) => {
      const path = "schedules/" + schedule;
      const tasks = path + "/tasks";
      switch (change.type) {
        case "run":
          return api(path + "/execute", post());
        case "delete":
          return api(path, del);
        case "save_task":
          return api(tasks + (change.task_id ? "/" + change.task_id : ""), post(change.task));
        case "remove_task":
          return api(tasks + "/" + change.task_id, del);
        case "reorder":
          return api(tasks + "/reorder", post({ order: change.order }));
      }
    },
  );
}
