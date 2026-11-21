import { Resend } from 'resend';

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;
const from = process.env.EMAIL_FROM ?? 'MarketAtlas <onboarding@resend.dev>';

// Sends via Resend; without RESEND_API_KEY it logs the email instead (local dev).
export async function sendEmail(to: string, subject: string, html: string) {
  if (!resend) {
    console.log(`[email] to=${to} subject="${subject}"\n${html}`);
    return;
  }
  const { error } = await resend.emails.send({ from, to, subject, html });
  if (error) console.error(`[email] failed to=${to}:`, error.message);
}

export const linkEmail = (text: string, url: string) =>
  `<p>${text}</p><p><a href="${url}">${url}</a></p>`;
