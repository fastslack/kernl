import { chmodSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sandboxTranscriptLines, type SandboxCapabilities, type SandboxDriverStatus, type SandboxRunOptions } from "../driver.js";

export abstract class BuiltinSandboxDriver {
  abstract readonly slug: string;
  abstract readonly name: string;
  abstract readonly capabilities: SandboxCapabilities;

  protected ready = false;
  protected lastError = "";
  protected daemonInfo: Record<string, unknown> = {};

  async stop(): Promise<void> {
    this.ready = false;
  }

  isReady(): boolean {
    return this.ready;
  }

  getStatus(): SandboxDriverStatus {
    return {
      slug: this.slug,
      name: this.name,
      ready: this.ready,
      source: "builtin",
      capabilities: this.capabilities,
      error: this.lastError || undefined,
      info: this.daemonInfo,
    };
  }

  protected writeBootstrap(wrapperDir: string, opts: SandboxRunOptions, skillNames: string[]): string {
    const bootstrapPath = resolve(wrapperDir, `${opts.runId}-bootstrap.sh`);
    const skillLinkLines: string[] = [];
    if (skillNames.length > 0) {
      skillLinkLines.push('mkdir -p "$HOME/.claude/skills"');
      for (const name of skillNames) {
        skillLinkLines.push(`ln -sfn /skills-readonly/${name} "$HOME/.claude/skills/${name}"`);
      }
    }
    const entry = opts.entryCommand ?? 'claude "$@"';
    const bootstrap = [
      "#!/bin/sh",
      "set -e",
      'mkdir -p "$HOME/.claude"',
      // Absent when LifeKernl has no session (or uses a pasted token): the CLI
      // then says "Not logged in", which the agent panel turns into sign-in.
      'if [ -f /mnt/claude.json ]; then cp /mnt/claude.json "$HOME/.claude.json"; chmod 600 "$HOME/.claude.json"; fi',
      'if [ -f /mnt/credentials.json ]; then cp /mnt/credentials.json "$HOME/.claude/.credentials.json"; chmod 600 "$HOME/.claude/.credentials.json"; fi',
      ...skillLinkLines,
      ...sandboxTranscriptLines(opts.transcriptDir),
      `exec ${entry}`,
      "",
    ].join("\n");
    writeFileSync(bootstrapPath, bootstrap, { encoding: "utf-8" });
    chmodSync(bootstrapPath, 0o755);
    return bootstrapPath;
  }
}
