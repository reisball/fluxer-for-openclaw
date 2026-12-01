// Use only fixed descriptions and validated numeric limits, never upstream error text.
export class OutboundAttachmentError extends Error {
  readonly code: string;
  readonly notice: string;
  constructor(code: string, notice: string) {
    super(`${code}: ${notice}`);
    this.code = code;
    this.notice = notice;
    this.name = "OutboundAttachmentError";
  }
}
