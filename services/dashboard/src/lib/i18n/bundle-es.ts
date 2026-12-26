import es from "./es.js";
import llmEs from "./llm-connect.es.js";
import mailSyncEs from "./mail-sync.es.js";
import storageEs from "./storage.es.js";
import attachEs from "./attachments.es.js";
import graphEs from "./graph.es.js";
import tmEs from "./time-machine.es.js";
import workingEs from "./working-hud.es.js";
import accessEs from "./access.es.js";
import inboxEs from "./inbox.es.js";
import opanelEs from "./opanel.es.js";
import homeEs from "./home.es.js";
import notificationsEs from "./notifications.es.js";
import architectureEs from "./architecture.es.js";
import commanderEs from "./commander.es.js";
import mailAccEs from "./mail-accounts.es.js";
import projectsEs from "./projects.es.js";

export default {
  ...es,
  ...llmEs,
  ...mailSyncEs,
  ...storageEs,
  ...attachEs,
  ...graphEs,
  ...tmEs,
  ...workingEs,
  ...accessEs,
  ...inboxEs,
  ...opanelEs,
  ...mailAccEs,
  ...projectsEs,
  ...homeEs,
  ...notificationsEs,
  ...architectureEs,
  ...commanderEs,
};
