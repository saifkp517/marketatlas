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

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const inviteEmail = (inviter: string, org: string, url: string) =>
  `<p>${escape(inviter)} invited you to join <b>${escape(org)}</b> on MarketAtlas.</p>` +
  `<p><a href="${url}">Accept the invitation</a></p>` +
  `<p style="color:#6b6e74">If you weren't expecting this, you can ignore this email.</p>`;

export const codeEmail =(otp: string) =>
  `<p>Your MarketAtlas sign-in code:</p>` +
  `<p style="font:600 28px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.2em">${otp}</p>` +
  `<p style="color:#6b6e74">It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>`;
