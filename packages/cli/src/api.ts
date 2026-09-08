/**
 * Thin fetch client for the Beacon dashboard API (see SPEC.md "API contract"). Uses Node 20's
 * global `fetch`/`FormData`/`File` — no axios/node-fetch dependency needed.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export interface ApiClientOptions {
  apiUrl: string;
  token?: string;
}

type QueryValue = string | number | boolean | undefined;

export class ApiClient {
  constructor(private readonly opts: ApiClientOptions) {}

  private buildUrl(path: string, query?: Record<string, QueryValue>): string {
    const base = this.opts.apiUrl.replace(/\/+$/, "");
    const suffix = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(`${base}${suffix}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private authHeaders(): Record<string, string> {
    return this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {};
  }

  private async handle<T>(res: Response): Promise<T> {
    const text = await res.text();
    let body: unknown;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    if (!res.ok) {
      throw new ApiError(res.status, describeError(res.status, body), body);
    }
    return body as T;
  }

  async get<T>(path: string, query?: Record<string, QueryValue>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.buildUrl(path, query), { headers: this.authHeaders() });
    } catch (err) {
      throw connectionError(this.opts.apiUrl, err);
    }
    return this.handle<T>(res);
  }

  async post<T>(path: string, json?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.buildUrl(path), {
        method: "POST",
        headers: { "content-type": "application/json", ...this.authHeaders() },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
    } catch (err) {
      throw connectionError(this.opts.apiUrl, err);
    }
    return this.handle<T>(res);
  }

  async patch<T>(path: string, json: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.buildUrl(path), {
        method: "PATCH",
        headers: { "content-type": "application/json", ...this.authHeaders() },
        body: JSON.stringify(json),
      });
    } catch (err) {
      throw connectionError(this.opts.apiUrl, err);
    }
    return this.handle<T>(res);
  }

  async delete<T>(path: string): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.buildUrl(path), { method: "DELETE", headers: this.authHeaders() });
    } catch (err) {
      throw connectionError(this.opts.apiUrl, err);
    }
    return this.handle<T>(res);
  }

  /** POSTs a multipart/form-data body — e.g. `deploy`'s bundle upload. Do not set Content-Type
   * yourself; `fetch` derives the multipart boundary from the `FormData` instance. */
  async postForm<T>(path: string, form: FormData): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.buildUrl(path), {
        method: "POST",
        headers: this.authHeaders(),
        body: form,
      });
    } catch (err) {
      throw connectionError(this.opts.apiUrl, err);
    }
    return this.handle<T>(res);
  }
}

function connectionError(apiUrl: string, cause: unknown): ApiError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new ApiError(0, `Could not reach ${apiUrl} (${reason})`, undefined);
}

/** Extracts a human-readable message from a Beacon error response, including zod's `.flatten()` shape. */
function describeError(status: number, body: unknown): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.error === "string") return record.error;
    if (record.error && typeof record.error === "object") {
      const flat = record.error as { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
      const parts: string[] = [];
      if (flat.formErrors?.length) parts.push(...flat.formErrors);
      if (flat.fieldErrors) {
        for (const [field, messages] of Object.entries(flat.fieldErrors)) {
          if (messages?.length) parts.push(`${field}: ${messages.join(", ")}`);
        }
      }
      if (parts.length > 0) return parts.join("; ");
    }
  }
  return `Request failed with status ${status}`;
}
