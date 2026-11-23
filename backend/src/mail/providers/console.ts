import type { MailProvider } from '../types';

// Local dev without credentials: print the email instead of sending it.
export const consoleProvider: MailProvider = {
  name: 'console',
  send({ to, subject, html, replyTo }) {
    const reply = replyTo ? ` replyTo=${replyTo}` : '';
    console.log(`[mail] to=${to}${reply} subject="${subject}"\n${html}`);
    return Promise.resolve();
  },
};
