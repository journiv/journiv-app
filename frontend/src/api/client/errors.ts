/**
 * What the API said, including the status code.
 *
 * The generated client throws the parsed response BODY on a failed request, so
 * by the time an error reaches a caller the status is gone — and "the Moment is
 * gone" and "the network is gone" become the same value. They are not the same
 * decision: dropping a draft's server identity because the Moment 404s is
 * correct, and doing it because a phone lost signal orphans a Moment nobody
 * will ever finalise.
 *
 * So `configureApiClient` wraps every failure in this. `status` is the HTTP
 * status, or `undefined` when the request never got an answer at all.
 */
export class ApiError extends Error {
  /** HTTP status, or undefined when the request never reached a response. */
  readonly status?: number;
  /** The parsed error body, exactly as the API sent it. */
  readonly body: unknown;

  constructor(
    message: string,
    options: { status?: number; body?: unknown; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ApiError";
    this.status = options.status;
    this.body = options.body;
  }
}

/** `detail` is FastAPI's error field; anything else falls back to the status. */
function messageFor(body: unknown, status?: number): string {
  if (typeof body === "string" && body.trim()) return body;
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) return detail;
  }
  return status ? `Request failed with status ${status}` : "Request failed";
}

/** Wraps whatever the generated client threw, keeping the response status. */
export function toApiError(caught: unknown, response?: Response): ApiError {
  if (caught instanceof ApiError) return caught;
  const status = response?.status;
  return new ApiError(messageFor(caught, status), {
    status,
    body: caught,
    cause: caught,
  });
}

/**
 * No answer from Journiv itself: the request never got through, or a proxy in
 * front of it said that Journiv is not there. Nothing was decided about the
 * request, so the same one is worth sending again.
 */
export function isUnreachable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === undefined || [502, 503, 504].includes(error.status))
  );
}

/**
 * A definite "this does not exist" from the server.
 *
 * Deliberately narrow: a thrown value with no status is NOT a 404. Every caller
 * of this is about to act on the absence of something, and "I could not ask"
 * must never be mistaken for "I asked and it is gone".
 */
export function isNotFound(caught: unknown): boolean {
  return caught instanceof ApiError && caught.status === 404;
}

/**
 * A definite answer that this person may not have the content: it was deleted,
 * or they lost access to it. Unlike every other failure, a copy already on this
 * device must not outlive it.
 */
export function isWithdrawn(caught: unknown): boolean {
  return (
    caught instanceof ApiError &&
    caught.status !== undefined &&
    [403, 404, 410].includes(caught.status)
  );
}

/**
 * The machine-readable reason in an error body: `detail.code` (core's sharing
 * routes) or `detail.error` (Journiv Plus licence errors). Undefined when the
 * body has neither.
 */
export function errorCode(caught: unknown): string | undefined {
  if (!(caught instanceof ApiError)) return undefined;
  const body = caught.body;
  if (!body || typeof body !== "object" || !("detail" in body))
    return undefined;
  const detail = (body as { detail: unknown }).detail;
  if (!detail || typeof detail !== "object") return undefined;
  const { code, error } = detail as { code?: unknown; error?: unknown };
  if (typeof code === "string") return code;
  return typeof error === "string" ? error : undefined;
}

/**
 * What the server said when it refused a request (a 4xx), in its own words:
 * `detail`, or `detail.message` beside a code. Undefined for anything else,
 * including a validation error's list of fields.
 */
export function refusalReason(caught: unknown): string | undefined {
  if (!(caught instanceof ApiError)) return undefined;
  const { status, body } = caught;
  if (!status || status < 400 || status >= 500) return undefined;
  const detail = (body as { detail?: unknown } | null | undefined)?.detail;
  const text =
    typeof detail === "string"
      ? detail
      : (detail as { message?: unknown } | null | undefined)?.message;
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
}

/** The entry moved underneath this edit; see docs/features/editor.md, "Concurrent edits". */
export function isConflict(caught: unknown): boolean {
  return caught instanceof ApiError && caught.status === 409;
}

/**
 * A TanStack Query `retry` predicate that only spins on failures a retry could
 * actually clear: the request never got an answer (offline, DNS, timeout — no
 * status) or the server said it broke (5xx). A 4xx is the server's considered
 * answer — 401/403 capability, 404 absence, 422 validation — and the caller
 * renders a state from it, so retrying only delays that state. Caps at two
 * attempts, matching the app's default `retry: 1` budget for transient blips.
 */
export function retryTransient(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (error instanceof ApiError && error.status !== undefined) {
    return error.status >= 500;
  }
  return true;
}
