import type { MailProvider } from '../types';

// Local dev without credentials: print the email instead of sending it.
export const consoleProvider: MailProvider = {
  name: 'console',
  send({ to, subject, html }) {
    console.log(`[mail] to=${to} subject="${subject}"\n${html}`);
    return Promise.resolve();
  },
};
