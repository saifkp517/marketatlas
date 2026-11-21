import nodemailer from 'nodemailer';
import type { MailProvider } from '../types';

// Gmail over SMTP with an app password (Google account → Security → App passwords).
// Gmail rewrites the From address to GMAIL_USER, so EMAIL_FROM only sets the display name.
export function gmailProvider(user: string, appPassword: string): MailProvider {
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass: appPassword },
  });
  return {
    name: 'gmail',
    async send(mail) {
      await transport.sendMail(mail);
    },
  };
}
