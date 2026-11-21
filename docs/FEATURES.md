# MarketAtlas — Features

Whole-product features (API + frontend), in build order.

## 1. Auth ✅ Done
- Passwordless sign-in with a 6-digit email code; Google sign-in
- First-run setup (about you, first workspace); invitees skip workspace steps
- Sign out; profile page with delete account (dev)

## 2. Organization (workspace) ✅ Done
- Personal workspace made on sign-up; workspace switcher; create workspace
- Roles: owner / admin / member / viewer; change role, remove member, leave
- Transfer ownership (typed confirm); last owner can't leave or be removed
- Invite several emails at once; hashed single-use token, 7-day expiry
- Pending invites: change role, resend, revoke (with undo)
- Accept-invite page: new account, sign in, wrong account, already member, expired/revoked
- Limits from Better Auth: 100 members, invite rate limit, no duplicate invites
- Audit log (Activity), live updates for all members
- Notifications (bell + email) for invites, role change, removal, new owner

## 3. Projects
- Project list for the current org
- Create project
- Archive project (hidden, history kept)

## 4. Project config
- Edit zones + markets/themes
- Save → validation errors shown if invalid
- Version history: who saved, when (read-only)

## 5. Reports
- "New report": pick date range (only dates with data)
- Status badge: queued / running / done / failed
- Report viewer (renders report.md)
- Report history list: date range, config version used, requested by

## 6. Report sharing (share_link → report)
- "Share" on a report → create view-only link
- Options: expiry, max uses
- Links list per report: uses so far, revoke button
- Public/recipient view: that one report only
- OPEN: must recipients log in?

## 7. Alert channels (org settings)
- Add channel: Discord / Telegram / Slack / email + secret
- Channel list; edit / remove
- Failure warning badge (from alert_delivery)

## 8. Alert rules (inside a project)
- New rule: watch zones / themes / project themes
- Threshold (z, default 3) + min stories (default 5)
- "Send to" checkboxes = org channels (rule_channel)
- On/off toggle

## 9. Spikes
- Project spike history: day, what spiked, stories vs normal, z, rule
- Per spike: delivery status per channel (sent / failed, time)

## 10. System (admin only, optional)
- Ingest health: GDELT files ok / missing / error (ingest_log)

## Decisions locked in
- Share links are per report, view-only; no project_member table
- Teammates get full access via org membership
- Channels belong to org, rules belong to project
