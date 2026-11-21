export type Mail = { to: string; subject: string; html: string };

// Every provider implements this. Swap providers with MAIL_PROVIDER, no code changes.
export interface MailProvider {
  readonly name: string;
  send(mail: Mail & { from: string }): Promise<void>;
}
