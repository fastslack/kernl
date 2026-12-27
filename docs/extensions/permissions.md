# Permissions

A permission says what your extension does with the user's data or machine.
You list them in `extension.json`:

```json
"permissions": ["network", "read:tasks"]
```

Before a user installs a community extension, LifeKernl shows each permission in
plain words and asks them to agree. When an update asks for a permission the
installed version did not have, the user is asked again, and the update waits
until they agree. Updates that ask for nothing new install on their own when
the user has automatic updates on.

## What permissions are, and what they are not

Permissions are a **declaration** that the user agrees to and the reviewer
checks against your code. The kernel does not sandbox a backend: your module
runs inside the kernel's process. That is why every version is reviewed, and
why a version whose code does something its permissions do not declare is
rejected, or revoked if it was already approved.

Declare exactly what your code does. Asking for more than you use makes users
less likely to install; asking for less is a reason to reject the version.

## The list

| Permission | Shown to the user as | Declare it when your code… |
|---|---|---|
| `network` | Connect to the internet | calls `fetch`, opens a WebSocket, or uses any client that talks to a server |
| `filesystem` | Read and write files on this computer | reads or writes files outside the kernel's database |
| `notifications` | Send you notifications | sends notifications to the user |
| `voice` | Use the microphone and speech | records or plays audio, or uses speech services |
| `read:contacts` / `write:contacts` | Read your contacts / Create, change and delete your contacts | reads or changes the user's contacts |
| `read:tasks` / `write:tasks` | Read your tasks / Create, change and delete your tasks | reads or changes tasks |
| `read:reminders` / `write:reminders` | Read your reminders / … | reads or changes reminders |
| `read:events` / `write:events` | Read your calendar events / … | reads or changes calendar events |
| `read:finance` / `write:finance` | Read your finances / … | reads or changes financial records |
| `read:health` / `write:health` | Read your health data / … | reads or changes health data |
| `module:<name>` | Use LifeKernl's `<name>` module | calls another LifeKernl module's tools |

Your own tables in the kernel's database need no permission.

## What the reviewer compares

When you upload, the store scans your bundle and lists, for the reviewer, every
place the code:

- starts a process (`child_process`, `Bun.spawn`);
- evaluates code (`eval`, `new Function`);
- reads environment variables;
- touches absolute paths;
- opens a connection, with the host when it is written in the code;
- looks minified or obfuscated.

The scan never rejects a version by itself. The reviewer reads each finding
and checks that a declared permission and your description cover it. If your
extension talks to a service, name the service in the description.

## Tool permissions are a different thing

Each tool also carries `permission: "<your-slug>:read"` or `":write"`. That one
is about **who** may call the tool in a LifeKernl shared by several people: a
user's role must grant it. The manifest permissions above are about **what**
the extension does.
