/**
 * An error that carries an HTTP status. The kernel recognises it by a brand,
 * not by class, because each extension bundle has its own copy of this file.
 */
const BRAND = Symbol.for("kernl.HttpError");

export class HttpError extends Error {
  readonly [BRAND] = true;

  constructor(
    readonly status: number,
    message: string,
    /** Response body in place of the default `{ error: message }`. */
    readonly body?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function isHttpError(err: unknown): err is HttpError {
  return typeof err === "object" && err !== null && (err as Record<symbol, unknown>)[BRAND] === true;
}
