import { type ExtensibleModule, defineModule } from "@lifekernl/extension-sdk";
import { tasksMigrations } from "./migrations/001_tasks.js";
import { TaskService } from "./service.js";
import { taskTools } from "./tools.js";
import { registerTasksRoutes } from "./api-routes.js";
import { tasksRpcActions } from "./rpc-actions.js";
import { queryTasks } from "./dashboard-queries.js";
import { tasksCalendarSource } from "./calendar.js";
import { OfficeTaskLink } from "./office-link.js";

export interface TasksModule extends ExtensibleModule {
  getService(): TaskService | null;
}

export function createTasksModule(): TasksModule {
  let serviceRef: TaskService | null = null;

  const mod = defineModule({
    name: "tasks",
    migrations: tasksMigrations,

    async init(ctx) {
      if (ctx.graph?.capabilities.cypher) {
        await ctx.graph.run(
          "CREATE CONSTRAINT task_id IF NOT EXISTS FOR (t:Task) REQUIRE t.id IS UNIQUE",
        );
      }

      const service = new TaskService(ctx.sqlite, () => ctx.graph);
      serviceRef = service;

      ctx.events.on("task.completed", async (payload) => {
        const { taskId } = payload as { taskId: string };
        service.update(taskId, { status: "done" });
      });

      // What an office left the operator to do is a task (office-link.ts). Best effort: a kernel without the agents
      // module has no agent_questions table, and the link reads nothing.
      const offices = new OfficeTaskLink(ctx.sqlite, service, ctx.events);
      service.onDone((task) => offices.done(task));
      ctx.events.on("agent:question_owed", async (payload) => {
        try { offices.owed((payload as { question_id: string }).question_id); } catch { /* the question stays in its office */ }
      });
      ctx.events.on("agent:question_resolved", async (payload) => {
        const p = payload as { question_id: string; status: string };
        try { offices.resolved(p.question_id, p.status); } catch { /* best effort */ }
      });
      try { offices.backfill(); } catch { /* best effort */ }

      return { service, events: ctx.events };
    },

    tools: (s) => taskTools(s.service),
    rpc: (s) => tasksRpcActions(s.service, s.events),
    graphBackfill: (s) => ({ name: "tasks", version: 1, order: 10, run: (g) => s.service.graphBackfill(g) }),

    dashboard: (s) => ({
      channels: [{ name: "tasks", query: (db) => queryTasks(db) }],
      calendarSources: [tasksCalendarSource],
      registerRoutes: (server) => {
        if (s && s.events) registerTasksRoutes(server, s.service, s.events);
      },
    }),
  });

  return Object.assign(mod, {
    getService() {
      return serviceRef;
    },
  });
}
