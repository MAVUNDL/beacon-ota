/**
 * Thin `fetch`-based client for the two device-facing endpoints in
 * `packages/server/src/routes/deviceApi.ts`. Request/response bodies are validated against the
 * `@beacon/shared` zod schemas at the boundary so a server-side contract change fails loudly
 * here instead of silently misbehaving on device.
 */
import {
  CheckForUpdateRequestSchema,
  CheckForUpdateResponseSchema,
  QaPreviewFeedbackRequestSchema,
  QaPreviewFeedbackResponseSchema,
  QaPreviewFetchRequestSchema,
  QaPreviewFetchResponseSchema,
  QaPreviewListRequestSchema,
  QaPreviewListResponseSchema,
  ReportStatusRequestSchema,
  type CheckForUpdateRequest,
  type CheckForUpdateResponse,
  type QaPreviewFeedbackRequest,
  type QaPreviewFeedbackResponse,
  type QaPreviewFetchRequest,
  type QaPreviewFetchResponse,
  type QaPreviewListRequest,
  type QaPreviewListResponse,
  type ReportStatusRequest,
} from "@beacon/shared";

export class BeaconApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "BeaconApiError";
  }
}

export interface ApiClientOptions {
  apiUrl: string;
  apiKey: string;
}

function baseHeaders(apiKey: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-Beacon-Key": apiKey,
  };
}

export async function checkForUpdate(
  options: ApiClientOptions,
  body: CheckForUpdateRequest,
): Promise<CheckForUpdateResponse> {
  const validatedBody = CheckForUpdateRequestSchema.parse(body);

  let res: Response;
  try {
    res = await fetch(`${options.apiUrl}/check-for-update`, {
      method: "POST",
      headers: baseHeaders(options.apiKey),
      body: JSON.stringify(validatedBody),
    });
  } catch (err) {
    throw new BeaconApiError(`check-for-update: network request failed (${String(err)})`);
  }

  if (!res.ok) {
    throw new BeaconApiError(`check-for-update: server responded ${res.status}`, res.status);
  }
  const json = await res.json();
  return CheckForUpdateResponseSchema.parse(json);
}

/**
 * Fire-and-forget-ish status reporting: callers `await` it when they want to know whether it
 * landed (e.g. the crash-report flush needs to know before clearing the native queue), but a
 * failed report-status call should generally never block/throw into update-apply logic — wrap
 * call sites accordingly (see `BeaconUpdater.ts`).
 */
export async function reportStatus(options: ApiClientOptions, body: ReportStatusRequest): Promise<void> {
  const validatedBody = ReportStatusRequestSchema.parse(body);

  let res: Response;
  try {
    res = await fetch(`${options.apiUrl}/report-status`, {
      method: "POST",
      headers: baseHeaders(options.apiKey),
      body: JSON.stringify(validatedBody),
    });
  } catch (err) {
    throw new BeaconApiError(`report-status: network request failed (${String(err)})`);
  }
  if (!res.ok) {
    throw new BeaconApiError(`report-status: server responded ${res.status}`, res.status);
  }
}

// ---------------------------------------------------------------------------
// QA version-switcher (packages/server/src/routes/qaPreview.ts) — see that file's doc comment for
// the full picture. Three thin wrappers, same shape as the two above: validate the request against
// the shared zod schema, throw a typed `BeaconApiError` on any network/non-2xx failure, validate
// the response too so a server-side contract drift fails loudly here rather than downstream.
// ---------------------------------------------------------------------------

export async function listQaPreviews(options: ApiClientOptions, body: QaPreviewListRequest): Promise<QaPreviewListResponse> {
  const validatedBody = QaPreviewListRequestSchema.parse(body);

  let res: Response;
  try {
    res = await fetch(`${options.apiUrl}/qa-preview/list`, {
      method: "POST",
      headers: baseHeaders(options.apiKey),
      body: JSON.stringify(validatedBody),
    });
  } catch (err) {
    throw new BeaconApiError(`qa-preview/list: network request failed (${String(err)})`);
  }
  if (!res.ok) {
    throw new BeaconApiError(`qa-preview/list: server responded ${res.status}`, res.status);
  }
  return QaPreviewListResponseSchema.parse(await res.json());
}

export async function fetchQaPreview(options: ApiClientOptions, body: QaPreviewFetchRequest): Promise<QaPreviewFetchResponse> {
  const validatedBody = QaPreviewFetchRequestSchema.parse(body);

  let res: Response;
  try {
    res = await fetch(`${options.apiUrl}/qa-preview/fetch`, {
      method: "POST",
      headers: baseHeaders(options.apiKey),
      body: JSON.stringify(validatedBody),
    });
  } catch (err) {
    throw new BeaconApiError(`qa-preview/fetch: network request failed (${String(err)})`);
  }
  if (!res.ok) {
    // 403 here specifically means "this device was never invited to preview this release" (see
    // qaPreview.ts) — surfaced as a normal BeaconApiError rather than a distinct type, since the
    // modal's only sensible response to any failure here is the same: show an error, don't crash.
    throw new BeaconApiError(`qa-preview/fetch: server responded ${res.status}`, res.status);
  }
  return QaPreviewFetchResponseSchema.parse(await res.json());
}

export async function submitQaFeedback(options: ApiClientOptions, body: QaPreviewFeedbackRequest): Promise<QaPreviewFeedbackResponse> {
  const validatedBody = QaPreviewFeedbackRequestSchema.parse(body);

  let res: Response;
  try {
    res = await fetch(`${options.apiUrl}/qa-preview/feedback`, {
      method: "POST",
      headers: baseHeaders(options.apiKey),
      body: JSON.stringify(validatedBody),
    });
  } catch (err) {
    throw new BeaconApiError(`qa-preview/feedback: network request failed (${String(err)})`);
  }
  if (!res.ok) {
    throw new BeaconApiError(`qa-preview/feedback: server responded ${res.status}`, res.status);
  }
  return QaPreviewFeedbackResponseSchema.parse(await res.json());
}
