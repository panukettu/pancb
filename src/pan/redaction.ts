export function redactCredentials(text: string) {
  const labeled =
    /\b[\w-]*(?:token|password|secret|api[_ -]?key)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,}]+)/giu;
  return text
    .replaceAll(/\bauthorization["']?\s*[:=]\s*[^\r\n,}]+/giu, "[redacted]")
    .replaceAll(
      /\b(?:pan\.bearer\.|bearer\s+)[\w.+/=-]+|\bsk-[\w-]{16,}|\b[\da-f]{64}\b/giu,
      "[redacted]",
    )
    .replaceAll(labeled, "[redacted]");
}
