"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

import { api, ApiError } from "@/lib/api";

/**
 * Where GitHub redirects the browser back to after an operator authorizes Beacon's OAuth App
 * (`?code=&state=`) — registered as this exact URL on the GitHub OAuth App itself
 * (`packages/server/src/lib/github.ts`'s `githubCallbackUrl()`). This page's only job is handing
 * `code`/`state` to the backend (which does the actual token exchange server-side, keeping the
 * client secret out of the browser entirely) and then getting out of the way.
 */
export default function GitHubCallbackPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [state, setState] = React.useState<"working" | "success" | "error">("working");
  const [message, setMessage] = React.useState<string | null>(null);
  const ranOnce = React.useRef(false);

  React.useEffect(() => {
    if (ranOnce.current) return; // StrictMode/fast-refresh double-invoke guard — a code is single-use
    ranOnce.current = true;

    const code = searchParams.get("code");
    const oauthState = searchParams.get("state");
    const githubError = searchParams.get("error_description") ?? searchParams.get("error");

    if (githubError) {
      setState("error");
      setMessage(githubError);
      return;
    }
    if (!code || !oauthState) {
      setState("error");
      setMessage("Missing the expected parameters from GitHub's redirect.");
      return;
    }

    api.integrations.github
      .callback({ code, state: oauthState })
      .then((res) => {
        setState("success");
        setMessage(`Connected as ${res.login}`);
        setTimeout(() => router.replace("/settings/integrations"), 1200);
      })
      .catch((err) => {
        setState("error");
        setMessage(err instanceof ApiError ? err.message : "Could not complete the GitHub connection");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
      {state === "working" && (
        <>
          <Loader2 className="text-muted-foreground size-8 animate-spin" />
          <p className="text-muted-foreground text-sm">Finishing up with GitHub…</p>
        </>
      )}
      {state === "success" && (
        <>
          <CheckCircle2 className="text-success size-8" />
          <p className="text-sm">{message}</p>
        </>
      )}
      {state === "error" && (
        <>
          <XCircle className="text-destructive size-8" />
          <p className="text-sm">{message}</p>
          <a href="/settings/integrations" className="text-sm underline underline-offset-4">
            Back to Integrations
          </a>
        </>
      )}
    </div>
  );
}
