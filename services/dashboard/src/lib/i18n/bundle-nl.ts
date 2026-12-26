import nl from "./nl.js";
import llmNl from "./llm-connect.nl.js";
import mailSyncNl from "./mail-sync.nl.js";
import storageNl from "./storage.nl.js";
import attachNl from "./attachments.nl.js";
import graphNl from "./graph.nl.js";
import tmNl from "./time-machine.nl.js";
import workingNl from "./working-hud.nl.js";
import accessNl from "./access.nl.js";
import inboxNl from "./inbox.nl.js";
import opanelNl from "./opanel.nl.js";
import homeNl from "./home.nl.js";
import notificationsNl from "./notifications.nl.js";
import architectureNl from "./architecture.nl.js";
import commanderNl from "./commander.nl.js";
import mailAccNl from "./mail-accounts.nl.js";
import projectsNl from "./projects.nl.js";

export default {
  ...nl,
  ...llmNl,
  ...mailSyncNl,
  ...storageNl,
  ...attachNl,
  ...graphNl,
  ...tmNl,
  ...workingNl,
  ...accessNl,
  ...inboxNl,
  ...opanelNl,
  ...mailAccNl,
  ...projectsNl,
  ...homeNl,
  ...notificationsNl,
  ...architectureNl,
  ...commanderNl,
};
