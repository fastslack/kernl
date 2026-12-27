/**
 * Extension permissions in plain words, for the consent dialog a community
 * extension shows before it installs.
 *
 * The names are the manifest's (`read:contacts`, `network`, `module:<name>`).
 * An unknown one is shown as itself rather than hidden: a permission nobody
 * can explain is exactly the one the user should see.
 */

const PLAIN: Record<string, string> = {
  'read:contacts': 'Read your contacts',
  'write:contacts': 'Create, change and delete your contacts',
  'read:tasks': 'Read your tasks',
  'write:tasks': 'Create, change and delete your tasks',
  'read:reminders': 'Read your reminders',
  'write:reminders': 'Create, change and delete your reminders',
  'read:events': 'Read your calendar events',
  'write:events': 'Create, change and delete your calendar events',
  'read:finance': 'Read your finances',
  'write:finance': 'Create, change and delete your financial records',
  'read:health': 'Read your health data',
  'write:health': 'Create, change and delete your health data',
  network: 'Connect to the internet',
  filesystem: 'Read and write files on this computer',
  notifications: 'Send you notifications',
  voice: 'Use the microphone and speech',
};

export function describePermission(permission: string): string {
  const known = PLAIN[permission];
  if (known) return known;
  const mod = /^module:([a-z][a-z0-9-]*)$/.exec(permission);
  if (mod) return `Use LifeKernl's ${mod[1]} module`;
  return permission;
}

/** The permissions in `wanted` that `had` did not include, sorted. */
export function addedPermissions(wanted: readonly string[], had: readonly string[]): string[] {
  const have = new Set(had);
  return [...new Set(wanted)].filter((p) => !have.has(p)).sort();
}
