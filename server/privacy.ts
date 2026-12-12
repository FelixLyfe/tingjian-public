// Minimum deterministic check; approval and source redaction remain necessary.
export function containsSensitiveText(value: string) {
  return /(?:1[3-9]\d{9})|(?:[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})|(?:\d{15,19}[Xx]?)|(?:https?:\/\/[^\s]*[?&][^\s]*)/.test(value);
}
