/**
 * A cheap, real safety net nobody else in this space runs: scanning the actual bundle bytes for
 * accidentally-committed secrets before they ship OTA to every device on the rollout. This is a
 * genuinely different failure mode than a leaked `.env` file in git — an OTA update goes straight
 * to production users' devices the moment it's live, with no code review gate most teams already
 * have for a normal PR merge.
 *
 * Works because of *when* this runs, not despite it: a release-mode Metro bundle is minified
 * (variable/property names get mangled beyond recognition — see `bundleDiff.ts`'s doc comment),
 * but string literals survive minification byte-for-byte. A hardcoded API key is a string literal.
 * So pattern-matching the raw bundle text for known secret shapes works just as well against a
 * real minified release bundle as it would against readable source.
 *
 * Deliberately pattern-based, not a general-purpose entropy scanner (which flags far more
 * false positives — a minified bundle is already dense with high-entropy-looking short
 * identifiers and hashes). Each pattern here matches a *specific* real credential format from a
 * real provider, the same approach tools like GitHub's push protection and gitleaks use for their
 * highest-confidence rules.
 */

export type SecretSeverity = "high" | "medium";

export interface SecretFinding {
  /** Human name of what matched, e.g. "AWS Access Key ID" — never the pattern's raw regex source. */
  kind: string;
  severity: SecretSeverity;
  /** Redacted: only enough of the match to help someone find and confirm it themselves, never
   *  enough to reconstruct or use the actual secret from this finding alone. */
  redacted: string;
}

interface SecretRule {
  kind: string;
  severity: SecretSeverity;
  pattern: RegExp;
}

// High severity: distinctive enough formats (a fixed provider prefix, or PEM's own literal
// header) that a real match is almost never a coincidence — these block a deploy by default.
// Medium: shapes that are still worth a human's attention but common enough elsewhere (a JWT
// shape, a generic `apiKey: "..."` assignment) that blocking on them would create real false
// positives — these only ever warn, never block.
const RULES: SecretRule[] = [
  { kind: "Private key block (PEM)", severity: "high", pattern: /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { kind: "AWS Access Key ID", severity: "high", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "GitHub personal access token", severity: "high", pattern: /\bgh[pousr]_[0-9A-Za-z]{36,}\b/ },
  { kind: "Slack token", severity: "high", pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { kind: "Stripe live secret key", severity: "high", pattern: /\bsk_live_[0-9A-Za-z]{24,}\b/ },
  { kind: "Google API key", severity: "high", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "Generic API key assignment", severity: "medium", pattern: /\b(api[_-]?key|apikey|secret[_-]?key)\s*[:=]\s*["'][0-9A-Za-z_-]{16,}["']/i },
  { kind: "JSON Web Token", severity: "medium", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

function redact(match: string): string {
  if (match.length <= 12) return `${match.slice(0, 2)}${"•".repeat(Math.max(match.length - 2, 3))}`;
  return `${match.slice(0, 6)}${"•".repeat(8)}${match.slice(-4)}`;
}

/** Scans one bundle's text for known secret shapes. Each rule reports at most one finding (the
 *  first match) — this is a "does this bundle need a human's attention" gate, not an exhaustive
 *  audit; a bundle with one leaked key almost always has others nearby from the same misconfigured
 *  build, and listing every occurrence wouldn't change what the response to the finding should be. */
export function scanForSecrets(bundleText: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const rule of RULES) {
    const match = rule.pattern.exec(bundleText);
    if (match) findings.push({ kind: rule.kind, severity: rule.severity, redacted: redact(match[0]) });
  }
  return findings;
}

export function hasBlockingFindings(findings: SecretFinding[]): boolean {
  return findings.some((f) => f.severity === "high");
}
