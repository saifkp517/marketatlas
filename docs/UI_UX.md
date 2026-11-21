# MarketAtlas — UI/UX Guide

The rulebook for every screen in `frontend/` (Next.js + shadcn/ui). The waitlist page
(`waitlist/`) is the source of truth for the look. If a screen would not sit naturally next
to the waitlist hero, it is wrong.

Read this whole file before building UI. When something isn't covered, pick the quietest
option that matches the rules below, then add the decision here.

---

## 1. The feel in one paragraph

Dark, calm, instrument-like. Near-black page, warm off-white text, thin grey hairlines, no
shadows, no gradients, no color except **one amber** that means "something is happening"
(a spike, an alert, a live state). Type is Geist at light weights, set large and tight.
Numbers and machine labels use Geist Mono. It should feel like a precise piece of lab
equipment, not a SaaS dashboard.

### Principles
1. **Amber is a signal, never decoration.** It marks spikes, alerts, live/running states and
   success confirmations. Never use it for buttons, links, borders or headings at rest.
2. **Hairlines, not boxes.** Structure comes from 1px `--line` lines and spacing. No
   drop shadows, no filled colored panels.
3. **Grey does the hierarchy.** Emphasis is made by moving between the text greys
   (`--fg` → `--fg-2` → `--fg-3` → `--fg-4`), not by bold weights or color.
4. **Light weights.** Headings are weight 400, body 400, buttons 500. Never 600+.
5. **Facts, not hype.** Copy is short, plain and specific (see §9).
6. **One primary action per view.** It's the off-white solid button. Everything else is ghost.

---

## 2. Design tokens

Put these in `frontend/app/globals.css`. Components use the tokens only, never raw hex.

```css
:root {
  /* Surfaces (darkest → lightest) */
  --bg:        #0b0d10;  /* page */
  --surface:   #0f1114;  /* pill nav, sidebar */
  --surface-2: #111316;  /* ghost button, card hover */
  --surface-3: #121417;  /* inputs */
  --surface-4: #15181c;  /* raised: popover, dialog, menu */

  /* Lines */
  --line:        #2a2d33;  /* every hairline */
  --line-strong: #5a5d64;  /* focus, active, hover border */

  /* Text (strong → faint) */
  --fg:   #e8e5de;  /* body text, headings */
  --fg-2: #a7a49e;  /* lede, secondary text */
  --fg-3: #8f8c87;  /* second line of a heading, labels */
  --fg-4: #6b6e74;  /* hints, placeholders, separators, timestamps */

  /* Solid button */
  --solid:       #f4f1ea;
  --solid-hover: #ffffff;
  --solid-fg:    #0b0d10;

  /* Signal */
  --amber:      #e0a030;
  --amber-dim:  #3a2a0e;   /* amber fill behind amber text */
  --danger:     #e5484d;   /* destructive + failed only */
  --danger-dim: #3a1416;

  /* Shape */
  --radius-sm: 8px;    /* badges, small controls */
  --radius:    10px;   /* buttons, inputs */
  --radius-lg: 14px;   /* cards, dialogs */
  --radius-pill: 999px;

  --font-sans: "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-mono: "Geist Mono", ui-monospace, Menlo, Consolas, monospace;

  --ease: cubic-bezier(.32, .72, 0, 1);
}

html { color-scheme: dark; }
body {
  background: var(--bg);
  color: var(--fg);
  font: 16px/1.5 var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
```

**Dark only.** There is no light theme. Do not add `dark:` variants or a theme toggle.

### shadcn mapping
shadcn components read their own variables (`--background`, `--primary`, `--border`, ...).
`globals.css` maps them onto ours once, so shadcn and Better Auth UI components come out
on-brand without per-component colors. Our token names (`--line`, `--solid`, `--fg-*`)
deliberately don't collide with shadcn's.

| shadcn var | ours |
|---|---|
| `--background` | `--bg` |
| `--foreground` | `--fg` |
| `--card` / `--card-foreground` | `--bg` / `--fg` (cards are outlined, not filled) |
| `--popover` / `--popover-foreground` | `--surface-4` / `--fg` |
| `--primary` / `--primary-foreground` | `--solid` / `--solid-fg` |
| `--secondary` / `--secondary-foreground` | `--surface-2` / `--fg` |
| `--muted` / `--muted-foreground` | `--surface` / `--fg-4` |
| `--accent` / `--accent-foreground` | `--surface-2` / `--fg` (hover rows, menu items) |
| `--destructive` | `--danger` |
| `--border` / `--input` | `--line` |
| `--ring` | `--line-strong` |
| `--radius` | `10px` |

### Tailwind
Tailwind v4 (shadcn's default). Every token is also a Tailwind color via `@theme inline`:
`bg-surface-3`, `text-fg-2`, `border-line`, `hover:border-line-strong`, `bg-solid`,
`text-solid-fg`, `text-amber`, `bg-amber-dim`, `text-danger`. Use these utilities, or the
shadcn ones (`bg-primary`, `text-muted-foreground`), never `text-[#...]` or Tailwind's
palette (`text-zinc-400`, `bg-amber-500`). Arbitrary values are fine for sizes from §3/§4
(`text-[17px]`, `tracking-[-0.035em]`, `min-[960px]:grid-cols-2`).

### Libraries (see `frontend/README.md`)
- **shadcn/ui** for every primitive. Add with `npx shadcn@latest add <name>`; don't
  hand-roll a button/input/dialog.
- **Better Auth UI** (`@daveyplate/better-auth-ui`) renders the auth forms, org switcher,
  members and invitations cards. Restyle it through its `classNames` prop to match §5
  (see `app/auth/[path]/auth-card.tsx`); don't fork its components.
- The waitlist figures live in `frontend/components/figure/` (copied from `waitlist/src`).

Fonts: Geist and Geist Mono via `next/font/google` in `app/layout.tsx` (weights 300/400/500
and 400), exposed as `--font-geist-sans` / `--font-geist-mono` and wired to Tailwind's
`font-sans` / `font-mono`.

---

## 3. Typography

| Role | Size | Weight | Line height | Tracking | Color |
|---|---|---|---|---|---|
| Display (auth/hero h1) | `clamp(40px, 4.6vw, 64px)` | 400 | 1.08 | -0.035em | `--fg`, 2nd line `--fg-3` |
| Page title (app h1) | 32px | 400 | 1.15 | -0.025em | `--fg` |
| Section title (h2) | 20px | 400 | 1.3 | -0.015em | `--fg` |
| Brand wordmark | 26px (22px mobile) | 400 | 1 | -0.02em | `--fg` |
| Lede | 19px (17px mobile) | 400 | 1.45 | 0 | `--fg-2`, max 34em |
| Eyebrow | 17px (15px mobile) | 400 | 1.4 | 0 | `--fg-2` / `--fg-3` |
| Body | 16px | 400 | 1.5 | 0 | `--fg` |
| Small / meta | 14px | 400 | 1.5 | 0 | `--fg-2` |
| Caption | 13px | 400 | 1.55 | 0 | `--fg-4` |
| Mono label | 10.5–11px, UPPERCASE | 400 | 1 | 0.08em | `--fg-4` |
| Mono value | 11–14px | 400 | — | 0 | `--fg` / `--fg-2`, `tabular-nums` |

Rules:
- The **two-tone heading** is the signature move: first line `--fg`, second line in a
  `<span>` with `--fg-3`. Use it on auth screens and empty states, e.g.
  "Welcome back, / *pick up where you left off.*"
- Eyebrows use `·` (middle dot) as a separator: `Built on GDELT · 100+ languages`.
- Use mono for anything a machine produced: z-scores, counts, dates in tables, tokens,
  file stamps, config versions (`v12`), IDs. Always `font-variant-numeric: tabular-nums`.
- Never bold for emphasis. Never italics. Never all-caps outside mono labels.

---

## 4. Spacing & layout

- Base unit 4px. Common steps: 8, 12, 16, 22, 28, 40, 48, 64, 88.
- Page container: `max-width: 1320px; margin: 0 auto; padding: 22px 32px 64px` (mobile
  `16px 16px 48px`).
- Form column: `max-width: 560px` for the waitlist-style inline form, `400px` for stacked
  auth forms.
- Gaps: 12px between inline controls, 16px between form fields, 40–48px between sections.
- Breakpoints: `960px` (two columns → one), `640px` (mobile: hide pill nav, stack forms).
- No horizontal scroll at 360px wide. Tables scroll inside their own container.

---

## 5. Components

### Buttons
| Variant | Use | Style |
|---|---|---|
| **Primary** | The one main action | bg `--solid`, text `--solid-fg`, weight 500, radius `--radius`, hover `--solid-hover` |
| **Ghost** | Everything else | bg `--surface-2`, 1px `--line`, text `--fg`, hover text `#fff` + `--line-strong` |
| **Text** | Inline links, "Forgot password?" | no bg/border, `--fg-2`, hover `--fg` |
| **Destructive** | Remove member, revoke link, delete channel | Ghost shape, text `--danger`; only solid `--danger` inside the confirm dialog |

Sizes: `lg` 56px tall / 0 28px / 17px (auth + hero forms), `md` 40px / 0 18px / 15px
(app default), `sm` 32px / 0 12px / 14px (table rows). Buttons never wrap text. Loading
state: keep width, swap the label for a quiet spinner in the same color plus disabled state.
Never an icon-only primary button.

### Inputs
- bg `--surface-3`, 1px `--line`, radius `--radius`, text `--fg`, placeholder `--fg-4`.
- Heights match buttons (`lg` 56px with 0 22px padding and 17px text, `md` 40px).
- Focus: `outline: none; border-color: --line-strong`. No glow rings.
- Label above the field, 14px `--fg-2`, 8px gap. Only the waitlist-style single-field form
  may hide its label (with `sr-only`).
- Error: border `--danger`, message below in 13px `--danger`, linked with `aria-describedby`.
- Placeholders are examples, not instructions: `you@newsroom.com`, not "Enter your email".
- Password fields get a ghost "Show" text toggle on the right.

### Cards ("plates")
Cards copy the seismograph card: outlined, not filled.
- 1px `--line`, radius `--radius-lg`, bg `--bg`, padding 24px (mobile 16px).
- Optional **corner labels**, the second signature move. They sit in the card's corners
  (absolute, inset 16px 18px):
  - top-left: figure number / kind, 13px `--fg-3` (e.g. `Fig. 3` or `Report`)
  - top-right: title, 13px `--fg`
  - bottom-left: hint, mono 10.5px uppercase `--fg-4` (e.g. `CLICK TO OPEN`)
  - bottom-right: readout, mono 11px tabular `--fg-3`, turns `--amber` when live/alerting
- Use corner labels on figure-like cards (charts, spike cards, report cards). Plain list
  cards don't need them.
- Hover (clickable cards): bg `--surface-2`, border `--line-strong`, 150ms.

### Pill nav
The waitlist's centered pill: 1px `--line`, radius pill, bg `--surface`, padding 11px 26px,
15px links separated by `·` in `--fg-4`. Use it for top-level marketing nav and for
**segmented tabs** inside the app (e.g. Rules · Spikes · Reports on a project).
Active tab: text `--fg`; inactive `--fg-2`.

### Status badges
Small pill: radius `--radius-sm`, 1px border, mono 11px uppercase, 2px 8px padding, with a
6px dot before the label.

| State | Dot | Text | Border/bg |
|---|---|---|---|
| queued | `--fg-4` | `--fg-3` | `--line` / none |
| running | `--amber`, pulsing | `--amber` | amber 40% / `--amber-dim` |
| done / sent / ok | `--fg` | `--fg` | `--line` / none |
| failed / error | `--danger` | `--danger` | danger 40% / `--danger-dim` |
| missing | `--fg-4` hollow | `--fg-3` | dashed `--line` |
| off (rule disabled) | none | `--fg-4` | `--line` / none |

Note: **done is neutral, not green.** Success is the quiet default; only change and failure
get color.

### Tables (TanStack via shadcn Data Table)
- No outer box; header row and rows separated by 1px `--line` hairlines.
- Header: mono 10.5px uppercase `--fg-4`, letter-spacing .08em.
- Rows 48px, 14px text. Numbers/dates right-aligned mono tabular.
- Row hover `--surface-2`. Whole row clickable when it opens something.
- Row actions in a ghost `…` menu at the far right, never a row of buttons.

### Dialogs, popovers, menus
- bg `--surface-4`, 1px `--line`, radius `--radius-lg`, no shadow (or the faintest
  `0 0 0 1px #00000026`). Overlay `#0b0d10` at 70%.
- Dialog title 20px weight 400; body 15px `--fg-2`; actions right-aligned, primary last.
- Destructive confirms name the thing: "Revoke this link? Anyone using it loses access."

### Toasts (sonner via shadcn)
Bottom-right, `--surface-4`, 1px border, 14px. Neutral by default; failures use a `--danger`
dot. No success checkmark icons in green. Keep them to one line.

### Empty states
Two-tone heading at section-title size + one line of `--fg-2` + one primary button.
E.g. "No projects yet, / *start by picking a region.*" [New project]. No illustrations
except the iso figures from `waitlist/src/iso` (see §7).

### Loading
- Skeletons: `--surface` blocks with radius matching the real element, a slow opacity
  pulse (1.6s). No shimmer gradients.
- Inline: a 14px spinner in `--fg-3`.

### Icons
lucide-react (ships with shadcn), 16px in text, stroke-width 1.5, color inherits. Use sparingly:
nav items, row menus, copy buttons. Never decorative icons in headings.

---

## 6. Layouts

### Auth layout (sign up, log in, verify, forgot/reset, accept invite)
Mirror the waitlist hero exactly:

```
┌──────────────────────────────────────────────────────────┐
│ MarketAtlas                                  [Ghost CTA] │  ← nav: brand left, ghost right
│                                                          │
│  Eyebrow · detail                ┌────────────────────┐  │
│  Big two-tone heading,           │                    │  │
│  second line in grey.            │  Seismograph card  │  │
│                                  │  (reuse component) │  │
│  Lede, one sentence.             │                    │  │
│                                  └────────────────────┘  │
│  [ form, max 400px ]                                     │
└──────────────────────────────────────────────────────────┘
```

- Grid `minmax(0,1fr) minmax(0,1.05fr)`, gap 48px, padding-top 88px. Below 960px the
  figure drops **below** the form (or is hidden on auth if it pushes the form off screen on
  mobile; the form always comes first).
- Ghost CTA top-right switches between "Log in" ↔ "Sign up".
- Reuse `waitlist/src/seismograph` and `waitlist/src/iso` by copying them into
  `frontend/components/figure/`. Do not redraw them.
- Forms use `lg` controls (56px), stacked, 16px gap, primary button full width.

Screen specifics (from FEATURES §1):

| Screen | Eyebrow | Heading (line 1 / grey line 2) | Body |
|---|---|---|---|
| Sign up | `Free while in beta` | Watch the world's news, / by place and theme. | name, email, password, [Create account]; "Continue with Google" ghost if enabled; small "Already have an account? Log in" |
| Log in | `MarketAtlas` | Welcome back, / pick up where you left off. | email, password + "Forgot password?" text link, [Log in] |
| Check your email | `One more step` | Check your inbox, / we sent a link to {email}. | [Resend email] ghost with 60s cooldown shown in mono; "Wrong address? Sign up again" |
| Verified / redirect | — | You're in. / Taking you to your workspace. | auto-redirect; amber status line like the waitlist's `.joined` |
| Forgot password | `Account` | Reset your password, / we'll email you a link. | email, [Send reset link]; then same "check your inbox" state |
| Reset password | `Account` | Choose a new password, / at least 8 characters. | new password, confirm, [Save password] |
| Accept invite | `Invitation` | {Inviter} invited you / to {Org name}. | [Accept invite] primary, [Decline] ghost; if logged out, sign-up/login form inline |

Confirmation text after an action uses the waitlist's `.joined` style: 16px `--amber`,
`role="status"`. That is the one place amber means "done": a moment of change, not a
resting state.

Errors on auth: show inline under the field, never reveal whether an email exists
("If that email has an account, we sent a link").

### App shell (everything after login)
```
┌───────────┬──────────────────────────────────────────────┐
│ Org ▾     │  Page title                    [Primary]     │
│           │  one-line --fg-2 description                 │
│ Projects  │  ───────────────────────────────────────────  │
│ Channels  │  content                                     │
│ Members   │                                              │
│           │                                              │
│ ───────── │                                              │
│ user · ⋯  │                                              │
└───────────┴──────────────────────────────────────────────┘
```
- Sidebar 240px, bg `--surface`, right hairline. Brand wordmark at 20px at top, then the
  **org switcher** (shadcn Command in a Popover: org name + chevron; list orgs, personal
  org first, "Create organization" at the bottom).
- Nav items 14px `--fg-2`, active `--fg` on `--surface-2` with radius `--radius-sm`.
- Bottom: user name + `⋯` menu (Account, Log out).
- Content max-width 1120px, padding 40px 48px. Page header: title 32px, optional
  description, primary action right-aligned, hairline below.
- Inside a project: project name as title, pill tabs under it (Overview · Config · Reports ·
  Rules · Spikes).
- Mobile (<960px): sidebar becomes a sheet opened from a top bar with the wordmark.

---

## 7. Data & figures

- **Amber = spike.** In every chart, normal values are `--fg` / `--fg-3` lines; spike days,
  threshold crossings and alerting values are `--amber`. Threshold line is a dashed
  `--fg-4` hairline that tints toward amber when crossed (as in the seismograph).
- Charts (Recharts): no gridlines except a faint horizontal `--line` set; axes mono 11px
  `--fg-4`; no legends when one series; tooltips use the popover style with mono values.
- Spike rows show the ratio as the hero number in mono: `42 stories · 6.1× normal · z 4.3`.
- Map (MapLibre): dark basemap tuned to `--bg`, land `--surface`, borders `--line`,
  selected zones outlined `--fg`, spiking zones `--amber`.
- The iso figure kit (`waitlist/src/iso`) is the only illustration style. Use it for empty
  states or explainers if needed, always inside an outlined plate with corner labels.

---

## 8. Motion

- Default transition: 150ms for hover color/border, 300ms for state color changes (e.g. a
  readout turning amber), easing `--ease`.
- Things that are live may move slowly: running badge dot pulses (1.6s), seismograph trace.
- No bouncing, no scale-on-hover, no slide-in page transitions. Dialogs fade + 4px rise in
  180ms.
- Honor `prefers-reduced-motion: reduce`: kill all transitions/animations (waitlist does
  `* { transition: none !important }`).

---

## 9. Copy & voice

- Plain, calm, specific. Sentence case everywhere ("Create project", not "Create Project").
- Lead with what happened, then the number: "Coverage of Strait of Hormuz spiked: 42
  stories, 6.1× normal."
- No exclamation marks, no emoji, no "Oops!", no "🚀". No predictions or opinions about
  markets (facts only).
- Buttons are verbs: "Create account", "Send reset link", "Revoke link", "Save config".
- Errors say what to do: "Password must be at least 8 characters." not "Invalid input."
- Dates: `21 Nov 2026` in prose, `2026-11-21` in tables (mono). Times UTC with `UTC` suffix.
- Use the `·` separator for inline metadata: `v12 · saved by Saif · 2h ago`.

---

## 10. Accessibility

- Text contrast: `--fg`, `--fg-2`, `--fg-3` pass AA on `--bg`. `--fg-4` is for hints and
  placeholders only, never essential text.
- Every input has a label (visible, or `sr-only` for the single-field inline form).
- Focus visible on everything: border `--line-strong`, or `box-shadow: 0 0 0 1px #4a4d54`
  on non-input elements. Never `outline: none` without a replacement.
- Status is never color-only: badges always carry a text label.
- Confirmation messages use `role="status"`; errors `role="alert"`.
- Hit targets ≥ 40px on mobile.

---

## 11. Feature patterns (from FEATURES.md)

| Feature | Pattern |
|---|---|
| Org switcher | Sidebar popover + Command list; current org has a `--fg` check; personal org labeled `Personal` in mono |
| Members | Table: name, email, role (select for owners/admins), joined; row `…` → Remove (destructive confirm). Pending invites as a second table below with Resend / Cancel in the row menu |
| Invite | Dialog: email + role select, [Send invite] |
| Projects list | Grid of plain outlined cards: name, region summary in `--fg-2`, mono `v12 · 3 rules`. Archived hidden behind a "Show archived" text toggle |
| Config editor | Two columns: map left, zones/themes Command multi-select right; sticky footer bar with [Save config]; validation errors listed inline in `--danger` above the button; version history in a right-side sheet as a mono list |
| New report | Dialog: date range picker (disable days with no data, `--fg-4` strikethrough), [Request report] |
| Reports list | Table: range, config version, requested by, status badge, created |
| Report viewer | Readable prose column max 720px, 17px body, headings in the type scale; corner-label header plate with range + version |
| Share links | Dialog from the report: expiry + max uses, [Create link]; created link in a mono read-only input with Copy ghost button; list of links with uses `3 / 10` mono and Revoke |
| Public report view | Auth-layout nav (brand only) + report viewer; no app chrome |
| Channels | Table with type, name, last delivery badge; failure badge if recent `failed`; add/edit in a dialog, secrets in password inputs, never shown again after save |
| Alert rules | List of outlined cards: what it watches, `z ≥ 3 · n ≥ 5` mono, channels as small neutral badges, shadcn Switch on the right (on = `--fg` track, not amber) |
| Spikes | Chart of daily counts with amber spike markers on top; table below: day, target, stories vs normal, z, rule, per-channel delivery badges |
| Ingest health | Mono grid of 15-minute cells per day: ok `--fg-4`, missing hollow, error `--danger` |

---

## 12. Don'ts

- No gradients, glows, glassmorphism, drop shadows or colored backgrounds.
- No amber buttons, amber links, or amber "brand" decorations.
- No green for success. No blue for links.
- No font weights above 500, no bold, no italics.
- No new fonts, no new colors. If you need one, add a token here first.
- No light theme, no theme toggle.
- No stock illustrations, emoji or decorative icons.
- No centered single-column marketing layouts for auth; use the split hero.

## 13. Checklist before finishing a screen
- [ ] Only tokens used, no raw hex in components
- [ ] One primary button on the view
- [ ] Amber appears only for live/spike/alert/just-confirmed states
- [ ] Headings weight 400, two-tone where it's a hero or empty state
- [ ] Machine values in mono with tabular nums
- [ ] Works at 360px wide, no horizontal page scroll
- [ ] Keyboard: every control reachable with visible focus
- [ ] Reduced motion respected
- [ ] Copy: sentence case, no exclamation marks, errors say what to do
