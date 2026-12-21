const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const inviteEmail = (inviter: string, org: string, url: string) =>
  `<p>${escape(inviter)} invited you to join <b>${escape(org)}</b> on MarketAtlas.</p>` +
  `<p><a href="${url}">Accept the invitation</a></p>` +
  `<p style="color:#6b6e74">The link works once and expires in 7 days. If you weren't expecting this, you can ignore this email.</p>`;

export const codeEmail = (otp: string) =>
  `<p>Your MarketAtlas sign-in code:</p>` +
  `<p style="font:600 28px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.2em">${otp}</p>` +
  `<p style="color:#6b6e74">It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>`;

export const acceptedEmail = (who: string, org: string) =>
  `<p>${escape(who)} accepted your invite and joined <b>${escape(org)}</b> on MarketAtlas.</p>` +
  `<p style="color:#6b6e74">You can manage members from the Members page.</p>`;

export const noticeEmail = (title: string, body: string, url: string) =>
  `<p><b>${escape(title)}</b></p>` +
  `<p>${escape(body)}</p>` +
  `<p><a href="${url}">Open MarketAtlas</a></p>`;

// A message from the feedback bot, to the owner. Replying goes to the sender when they left an email.
export const feedbackEmail = (f: {
  message: string;
  email: string | null;
  name: string | null;
  signedIn: boolean;
}) => {
  const who = [f.name, f.email && `<${f.email}>`].filter(Boolean).join(' ');
  const from = `${who || 'Someone who left no email'} (${f.signedIn ? 'signed in' : 'guest'})`;
  const line = f.message.replace(/\s+/g, ' ');
  return {
    subject: `Feedback: ${line.length > 60 ? `${line.slice(0, 60)}…` : line}`,
    html:
      `<p style="white-space:pre-wrap">${escape(f.message)}</p>` +
      `<p style="color:#6b6e74">From ${escape(from)}</p>`,
    text: `${f.message}\n\nFrom ${from}`,
  };
};

// Waitlist welcome. Written as a personal note from Saif, so it's plain on purpose:
// no logo, no buttons, just a letter. Keep the HTML and text versions in sync.
// With a first name it reads like a personal email: "Sam, you're in (and you're early)".
const welcomeSubject = (first: string | null) =>
  first
    ? `${first}, you're in (and you're early)`
    : "You're in (and you're early): MarketAtlas";

const welcomeParagraphs = (name: string) => [
  `Hey ${name},`,
  "Thank you. Seriously. MarketAtlas isn't live yet, and you signed up anyway. That kind of early trust is rare.",
  "I'm Saif, and I'm building this. Here is the quick version of what you just signed up for:",
  'The world produces too much noise every day, and the signals that actually matter to your work get buried. MarketAtlas tracks coverage across specific regions and themes, and pings you the second a story starts spiking, right inside Slack, Discord, Telegram, or your inbox.',
  "Because you're on the early list, you get:",
];
const welcomePerks = [
  'Free access throughout the entire beta.',
  'Unlimited projects and generous agent usage.',
];
const welcomeClosing = [
  "Since you're one of the first people here, you get to shape how this works. Hit reply and tell me: What's the most annoying part about how you track news or market shifts right now?",
  'This goes straight to my personal inbox, and I read every single one.',
  "I'll ping you the moment your spot opens up (plus the occasional build update, no spam, ever).",
];

export const welcomeEmail = (name: string | null) => {
  // First name only (Sam Lee -> Sam); no name given -> there.
  const first = name?.trim().split(/\s+/)[0] || null;
  const who = first ?? 'there';
  const p = (s: string) => `<p style="margin:0 0 16px">${escape(s)}</p>`;
  const html =
    `<div style="font:15px/1.6 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2328;max-width:560px">` +
    welcomeParagraphs(who).map(p).join('') +
    `<ul style="margin:0 0 16px;padding-left:20px">${welcomePerks.map((s) => `<li>${escape(s)}</li>`).join('')}</ul>` +
    welcomeClosing.map(p).join('') +
    `<p style="margin:0 0 16px">Talk soon,<br>Saif<br>Founder, MarketAtlas</p>` +
    `</div>`;
  const text = [
    ...welcomeParagraphs(who),
    welcomePerks.map((s) => `- ${s}`).join('\n'),
    ...welcomeClosing,
    'Talk soon,\nSaif\nFounder, MarketAtlas',
  ].join('\n\n');
  return { subject: welcomeSubject(first), html, text };
};
