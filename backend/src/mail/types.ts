export type Mail = {
  to: string;
  subject: string;
  html: string;
  // Plain-text version, for clients that prefer it and for spam filters.
  text?: string;
  replyTo?: string;
  // Extra headers, e.g. List-Unsubscribe.
  headers?: Record<string, string>;
};

// Every provider implements this. Swap providers with MAIL_PROVIDER, no code changes.
export interface MailProvider {
  readonly name: string;
  send(mail: Mail & { from: string }): Promise<void>;
}
