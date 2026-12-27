import type { ZodType, output } from "zod";

/** What a tool answers. The kernel hands it to MCP clients and agents as is. */
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  structuredContent?: unknown;
}

/** A tool as the kernel registers it. Build one with `defineTool`. */
export interface Tool {
  name: string;
  description: string;
  inputSchema: ZodType<unknown>;
  handler: (args: unknown) => Promise<ToolResult>;
  /** What a user's role must grant to call it, `<module>:<read|write>`. Default: read off the name. */
  permission?: string;
  /** Publishes or sends something outside LifeKernl (post, email, upload). Project runs draft these for approval. */
  outbound?: boolean;
  /** Side effects, `"<resource>.<verb>:<count>"`, e.g. `"email.sent:1"`. Empty for read-only tools. */
  sideEffects?: string[];
  tags?: string[];
}

/** Plain text. */
export function text(value: string): ToolResult {
  return { content: [{ type: "text", text: value }] };
}

/** A JSON value, as text for every client and as structured content for the ones that read it. */
export function json<T>(value: T, display?: string): ToolResult {
  return {
    content: [{ type: "text", text: display ?? JSON.stringify(value, null, 2) }],
    // MCP wants an object: a list goes out as { items }.
    structuredContent: Array.isArray(value) ? { items: value } : value,
  };
}

/** A failure the model should read and act on. */
export function error(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

// Typed by the schema, not by its output: the rest of ZodType's parameters
// differ between zod 3 and 4, and an extension may build with either.
export interface ToolSpec<S extends ZodType> extends Omit<Tool, "inputSchema" | "handler"> {
  /** Arguments, as a zod schema. They are validated before `run` sees them. */
  input: S;
  /** Return a result, or a string for plain text. A thrown error becomes an error result. */
  run: (args: output<S>) => Promise<ToolResult | string> | ToolResult | string;
}

/**
 * A tool whose arguments are validated and whose errors come back as error
 * results instead of exceptions. The model reads what went wrong and can
 * call again; an exception would only tell it that the call failed.
 */
export function defineTool<S extends ZodType>(spec: ToolSpec<S>): Tool {
  const { input, run, ...rest } = spec;
  return {
    ...rest,
    inputSchema: input as ZodType<unknown>,
    async handler(args: unknown): Promise<ToolResult> {
      const parsed = input.safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.length ? i.path.join(".") : "(arguments)"}: ${i.message}`)
          .join("; ");
        return error(`Invalid arguments for ${spec.name}: ${issues}`);
      }
      try {
        const out = await run(parsed.data as output<S>);
        return typeof out === "string" ? text(out) : out;
      } catch (err) {
        return error(err instanceof Error ? err.message : String(err));
      }
    },
  };
}
