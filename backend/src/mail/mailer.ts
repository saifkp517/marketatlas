import { consoleProvider } from './providers/console';
import { gmailProvider } from './providers/gmail';
import { resendProvider } from './providers/resend';
import type { Mail, MailProvider } from './types';

// MAIL_PROVIDER=gmail | resend | console. Unset: the first one with credentials, else console.
function pickProvider(): MailProvider {
  const { MAIL_PROVIDER, GMAIL_USER, GMAIL_APP_PASSWORD, RESEND_API_KEY } =
    process.env;
  const choice =
    MAIL_PROVIDER ??
    (GMAIL_USER && GMAIL_APP_PASSWORD
      ? 'gmail'
      : RESEND_API_KEY
        ? 'resend'
        : 'console');
  switch (choice) {
    case 'gmail':
      if (!GMAIL_USER || !GMAIL_APP_PASSWORD)
        throw new Error(
          'MAIL_PROVIDER=gmail needs GMAIL_USER and GMAIL_APP_PASSWORD',
        );
      return gmailProvider(GMAIL_USER, GMAIL_APP_PASSWORD);
    case 'resend':
      if (!RESEND_API_KEY)
        throw new Error('MAIL_PROVIDER=resend needs RESEND_API_KEY');
      return resendProvider(RESEND_API_KEY);
    case 'console':
      return consoleProvider;
    default:
      throw new Error(`Unknown MAIL_PROVIDER "${choice}"`);
  }
}

const provider = pickProvider();
const from = process.env.EMAIL_FROM ?? 'MarketAtlas <onboarding@resend.dev>';
console.log(`[mail] provider=${provider.name}`);

// RFC 2606 reserved names can't receive mail; log instead of bouncing through Gmail.
const reserved = /@(example\.(com|org|net)|[^@]+\.(test|invalid|localhost))$/i;

// Never throws: a failed email is logged, not surfaced to the request that triggered it.
// Resolves true when the provider accepted it, false when it failed.
export async function sendMail(mail: Mail): Promise<boolean> {
  if (reserved.test(mail.to)) {
    await consoleProvider.send({ ...mail, from });
    return true;
  }
  try {
    await provider.send({ ...mail, from });
    return true;
  } catch (err) {
    console.error(
      `[mail] ${provider.name} failed to=${mail.to}:`,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}
