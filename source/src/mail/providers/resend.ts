import { Resend } from 'resend';
import type { MailProvider } from '../types';

export function resendProvider(apiKey: string): MailProvider {
  const resend = new Resend(apiKey);
  return {
    name: 'resend',
    async send(mail) {
      const { error } = await resend.emails.send(mail);
      if (error) throw new Error(error.message);
    },
  };
}
