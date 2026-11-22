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
      const info = await transport.sendMail(mail);
      // Gmail can accept the message but still refuse some recipients: treat that as a failure.
      if (info.rejected.length)
        throw new Error(
          `rejected ${info.rejected.join(', ')}: ${info.response}`,
        );
      console.log(
        `[mail] gmail sent to=${mail.to} id=${info.messageId} response="${info.response}"`,
      );
    },
  };
}
