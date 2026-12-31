// Fixed vocabulary only. Never copy a thrown value, message, name, stack or
// arbitrary code into a log or a user notice, even when following a cause.
const known = {
  plugin_unavailable: "openclaw", runtime_inactive: "openclaw", inventory_retired: "openclaw", database_reference_released: "openclaw",
  dispatch_not_sent: "openclaw", config_changed: "plugin", invalid_target: "plugin", invalid_token: "plugin",
  rate_limited: "fluxer", authentication: "fluxer", forbidden: "fluxer", not_found: "fluxer",
  too_large: "fluxer", rejected: "fluxer", service_error: "fluxer",
  unconfirmed: "transport", request_failed: "transport", startup_failed: "transport",
} as const;

type Known = keyof typeof known;
type Reason = Known | "oversize" | "disabled" | "timeout" | "aborted" | "network" | "filesystem" | "permission" | "type" | "syntax" | "unknown";
export type FailureReason = Reason | "empty" | "busy" | "unavailable" | "invalid_attachment" | "scope_denied";

// Preserve public error identity and retry semantics without retaining
// the provider exception or any of its untrusted fields.
const tagged = new WeakMap<object, Reason>();
export function tagFailure<T extends Error>(error: T, reason: Reason): T {
  tagged.set(error, reason);
  return error;
}

export function failureSource(reason: FailureReason) {
  return Object.hasOwn(known, reason) ? known[reason as Known] : undefined;
}

export function rejectionReason(status: number): Reason {
  switch (status) {
    case 401: return "authentication";
    case 403: return "forbidden";
    case 404: return "not_found";
    case 413: return "too_large";
    case 429: return "rate_limited";
  }
  if (status >= 500 && status < 600) return "service_error";
  return status >= 400 && status < 500 && status !== 408 ? "rejected" : "unconfirmed";
}

function own(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

export function failureReason(error: unknown): Reason {
  let fallback: Reason = "unknown";
  // A bounded walk also terminates cycles and adversarial cause chains.
  for (let depth = 0; depth < 5 && error && typeof error === "object"; depth++) {
    try {
      const reason = tagged.get(error);
      if (reason) return reason;
      switch (own(error, "code")) {
        case "fluxer_attachment_upload_timeout": return "timeout";
        case "fluxer_attachment_upload_cancelled": return "aborted";
        case "fluxer_attachment_upload_unconfirmed": return "unconfirmed";
        case "fluxer_attachment_auth_failed": return "authentication";
        case "fluxer_attachment_permission_denied": return "forbidden";
        case "fluxer_attachment_rate_limited": return "rate_limited";
        case "fluxer_attachment_rejected_by_instance": return "rejected";
        case "fluxer_attachment_size_exceeded": return "too_large";
        case "ETIMEDOUT": case "UND_ERR_CONNECT_TIMEOUT": case "UND_ERR_HEADERS_TIMEOUT":
        case "UND_ERR_BODY_TIMEOUT": return "timeout";
        case "ABORT_ERR": return "aborted";
        case "ECONNRESET": case "ECONNREFUSED": case "EAI_AGAIN": case "ENOTFOUND":
        case "ENETUNREACH": case "EPIPE": return "network";
        case "EACCES": case "EPERM": return "permission";
        case "ENOSPC": case "EROFS": case "ENOENT": return "filesystem";
      }
      switch (own(error, "name")) {
        case "PluginInstanceUnavailableError": return "plugin_unavailable";
        case "PluginInventoryRetiredError": return "inventory_retired";
        case "PlatformMessageNotDispatchedError": fallback = "dispatch_not_sent"; break;
        case "TimeoutError": return "timeout";
        case "AbortError": return "aborted";
      }
      // These OpenClaw errors have no structured code. Only accept exact invariants.
      const message = own(error, "message");
      if (message === 'Plugin "fluxer-for-openclaw" runtime is no longer active.' ||
          message === "Plugin fluxer-for-openclaw is retiring") return "runtime_inactive";
      if (message === "Agent database execution reference is released") return "database_reference_released";
      if (error instanceof DOMException) {
        const name = Object.getOwnPropertyDescriptor(DOMException.prototype, "name")?.get?.call(error);
        if (name === "TimeoutError") return "timeout";
        if (name === "AbortError") return "aborted";
      }
      if (fallback === "unknown") {
        if (error instanceof TypeError) fallback = "type";
        if (error instanceof SyntaxError) fallback = "syntax";
      }
      error = own(error, "cause");
    } catch { break; }
  }
  return fallback;
}
