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
