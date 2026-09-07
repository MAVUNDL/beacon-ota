/**
 * Thin `fetch`-based client for the two device-facing endpoints in
 * `packages/server/src/routes/deviceApi.ts`. Request/response bodies are validated against the
 * `@beacon/shared` zod schemas at the boundary so a server-side contract change fails loudly
 * here instead of silently misbehaving on device.
 */
import {
  CheckForUpdateRequestSchema,
  CheckForUpdateResponseSchema,
  ReportStatusRequestSchema,
  type CheckForUpdateRequest,
  type CheckForUpdateResponse,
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
