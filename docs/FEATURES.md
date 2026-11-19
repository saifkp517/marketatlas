# MarketAtlas — Frontend Features

## 1. Auth
- Sign up (email + password, Google optional)
- "Check your email" screen → verify link
- Log in / log out / forgot password / reset password

## 2. Organization
- Org switcher (personal org + others)
- Members page: list, roles (owner/admin/member), remove
- Invite by email; pending invites list (resend / cancel)
- Accept-invite screen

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
