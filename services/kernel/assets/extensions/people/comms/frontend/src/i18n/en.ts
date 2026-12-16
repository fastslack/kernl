import type { Dict } from "$shared/i18n";

const en: Dict = {
  "header.title": "Comms",
  "header.sub": "Multi-channel communications",
  "action.compose": "+ Compose",
  "loading.comms": "Loading comms...",

  "kpi.drafts": "Drafts",
  "kpi.sent30": "Sent (30d)",
  "kpi.archived": "Archived",
  "kpi.failed": "Failed",
  "kpi.status": "Status",
  "kpi.contact": "Contact",
  "kpi.task": "Task",

  "tab.drafts": "Drafts",
  "tab.sent": "Sent",
  "tab.search": "Search",
  "tab.accounts": "Accounts",

  "empty.drafts": "No drafts",
  "empty.sent": "No sent messages",
  "empty.search": "Search your Gmail inbox",
  "empty.accounts": "No accounts configured",

  "common.nosubject": "(no subject)",
  "common.norecipient": "No recipient",
  "common.to": "To: {to}",
  "common.from": "From: {from}",
  "common.unknown": "unknown",
  "common.cancel": "Cancel",
  "common.error": "Error: {message}",

  "search.placeholder": "Search Gmail inbox...",
  "search.button": "Search",

  "account.connected": "connected",
  "account.disconnected": "not connected",

  "status.draft": "draft",
  "status.ready": "ready",
  "status.sending": "sending",
  "status.sent": "sent",
  "status.failed": "failed",
  "status.archived": "archived",
  "status.pending": "pending",

  "direction.inbound": "inbound",
  "direction.outbound": "outbound",

  "channel.email": "email",

  "nav.backcomms": "← Back to Comms",
  "nav.back": "← Back",

  "field.channel": "Channel",
  "field.to": "To",
  "field.cc": "CC",
  "field.bcc": "BCC",
  "field.subject": "Subject",
  "field.body": "Body",

  "compose.title": "Compose",
  "compose.sub": "New communication",
  "compose.body.placeholder": "Write your message...",
  "compose.error.body": "Body is required",
  "compose.creating": "Creating...",
  "compose.save": "Save as Draft",

  "edit.title": "Edit Draft",
  "edit.loading": "Loading draft...",
  "edit.tab.edit": "Edit",
  "edit.tab.preview": "Preview",
  "edit.viewthread": "View thread →",
  "edit.save": "Save Draft",
  "edit.markready": "Mark Ready",
  "edit.backtodraft": "Back to Draft",
  "edit.send": "Send",
  "edit.saving": "Saving...",
  "edit.saved": "Saved",
  "edit.updating": "Updating...",
  "edit.updated": "Updated to {status}",
  "edit.sending": "Sending...",
  "edit.sent": "Sent!",
  "edit.attachments": "Attachments ({n})",
  "edit.timestamps": "Created: {created} · Updated: {updated}",

  "thread.title": "Thread",
  "thread.count.one": "{n} message",
  "thread.count.other": "{n} messages",
  "thread.loading": "Loading thread...",
  "thread.notfound": "Thread not found",

  "campaign.title": "Campaign",
  "campaign.loading": "Loading campaign...",
  "campaign.notfound": "Not found",
  "campaign.kpi.total": "Total",
  "campaign.kpi.sent": "Sent",
  "campaign.kpi.failed": "Failed",
  "campaign.kpi.pending": "Pending",
  "campaign.empty": "No recipients in campaign",
};

export default en;
