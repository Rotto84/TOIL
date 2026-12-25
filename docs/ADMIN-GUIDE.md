# TOIL Tracker

A small internal web application for tracking **TOIL (Time Off In Lieu)**: hours banked by working outside normal hours, and hours taken back as time off. Teams, managers, reporting and a full audit trail are built in.

*Last updated: December 2026. Back to the [project README](../README.md).*

---

## 1. Contents

1. [Features](#2-features)
2. [Architecture and requirements](#3-architecture-and-requirements)
3. [Deployment](#4-deployment)
4. [Configuration reference](#5-configuration-reference)
5. [Microsoft Entra ID (Azure AD) sign-in and MFA](#6-microsoft-entra-id-azure-ad-sign-in-and-mfa)
6. [First run and user administration](#7-first-run-and-user-administration)
7. [Operations: monitoring, backup, restore, upgrade](#8-operations)
8. [Security](#9-security)
9. [Troubleshooting](#10-troubleshooting)
10. [Known limitations](#11-known-limitations)
11. [Production go-live checklist](#12-production-go-live-checklist)
12. [Data model](#13-data-model)

---

## 2. Features

**Interface**
- A dark, modern interface with a sidebar for navigation, a balance dashboard on *My TOIL* (available balance, quick time-off booking with a live day/hour summary, next public holiday, remaining-hours chart, recent activity), and a redesigned sign-in screen that shows your custom name and logo. It adapts to tablets and phones, and printed reports use a light layout.
- The theme is defined by a handful of colour variables at the top of `public/index.html`, so a light theme or brand colours can be added without restructuring the pages.

**Tracking time**
- Each person adds **earned** (banked) and **taken** (time off) entries with a date, hours and reason.
- A reason is required for earned time and optional for time off.
- **Multi-day time off:** choose a date range and hours per day (default 8). One entry is created per day, optionally skipping weekends (up to 60 days at once). Each day can be edited or deleted individually.
- Live balance on the *My TOIL* page. Future-dated time off is deducted as soon as it is booked.
- Dates are limited to 1 Jan 2026 – 31 Dec 2100; a single entry is limited to 24 hours.

**Teams and roles**
- Any number of **teams**. A person can belong to several teams, and a team can have several managers.
- Four roles, chosen when a user is added (and editable later): **Teammate**, **Team lead**, **Director**, **Admin**.
  - *Teammate*: manages their own entries and sees their own report.
  - *Team lead / Director*: everything a teammate can do, plus a **Teams** tab for the teams they manage: balances per person, drill-down into entries, and corrections on behalf of team members. (Leads and directors currently have identical permissions; the title is a label.)
  - *Admin*: sees every team and report, creates teams, adds/edits/removes users, resets passwords and changes settings.
- Users have a **full name** (shown in reports, tables and the audit trail). It falls back to the email address if blank.

**Corrections and audit trail**
- Managers and admins can add, edit or delete a team member's entries. A **note explaining the change is mandatory**.
- Every entry create, edit and delete (including people's own) is recorded with who, when, before/after values and the note. Owners and their managers see this on the **History** panel. Audit rows are never deleted by the application.
- **Admin activity log** (Admin tab): users added, changed or removed, role and team changes, password resets, Microsoft account links, team creation/deletion and settings changes are recorded with who and when. Passwords are never logged.

**Reports** (browser-based, no external services)
- Tiles: *Remaining today*, *Booked upcoming*, *Left after booked time off*, *Total earned*, *Total taken*.
- Charts: earned vs taken per month, and remaining hours at the end of each month (projected into upcoming months, with a "Today" marker).
- Month-by-month table, and a per-person remaining-hours table for team reports.
- Managers choose a whole team or an individual; teammates see their own report.
- **Yearly report** (own tab): pick a calendar year and a person or team. It shows the opening balance on 1 January (carried over from earlier years), hours earned and taken, booked future time off, the closing balance on 31 December, month-by-month charts and table, a per-person table for teams, and every entry with its reason. Download it as **CSV** (spreadsheet-safe: text cells that start with `=`, `+`, `-` or `@` are neutralised) or use **Print / save as PDF**, which hides the navigation and uses a print layout.

**Holidays, team notices and Outlook out-of-office**
- Each person has a **country**, set by an admin on the user form (207 countries). Public and bank holidays come from a **bundled offline library** (`date-holidays`), so the server needs no internet access for holiday data. Holidays are nationwide only; regional or state holidays are not included.
- **Holidays tab:** *My public holidays* for the chosen year (with a status column showing what has been sent) and a *Team holiday calendar* showing, for the next 30 to 365 days, which teammates are off and in which country. People with no country set are listed so gaps are visible.
- **Notify my team:** on an upcoming holiday the person can email their team(s) (everyone who is a member or manager of those teams), with the team in BCC and the person in copy. There are two ways to send it, and the server offers whichever is set up:
  - **Microsoft Outlook:** sent **from the person's own mailbox** through Microsoft Graph, and it appears in their Sent Items.
  - **SMTP (your own mail server):** sent from one shared address (for example `toil@company.com`) shown as "Sam Taylor via TOIL Tracker", with **Reply-To set to the person**. This needs no Microsoft account, so it works for organisations that do not use Exchange and for people who sign in with a password. See section 6b.
  - When both are available the person chooses each time. Sending again asks for confirmation, and there is a limit of 5 team emails per person per 24 hours either way.
- **Automatic out-of-office:** optionally set the person's **Outlook automatic reply** for the holiday (scheduled in their mailbox time zone, with a chosen last day out of up to 30 days, an editable message and a choice of audience). An existing automatic reply is never overwritten without asking first.
- The **automatic out-of-office reply needs Microsoft 365** (an Exchange Online mailbox) and sign-in with Microsoft; see section 6 for the extra Entra permissions. SMTP cannot set an automatic reply, so people on an SMTP-only server get an editable out-of-office message to copy into their own mail program. Without either, the calendar still works and only the email buttons are affected.

**Admin settings**
- **Branding:** admins set the application name and upload a logo (PNG, JPEG or WebP, up to 512 KB) from the Admin tab. They appear on the login screen, in the header and in the browser tab. SVG logos are refused because they can carry script and the login page is public. The logo is stored in the database, so it is included in backups.
- **Allow negative balances** (default on). When off, any change that would push someone's balance below zero is blocked, including time off, edits and deletion of earned time already used. People already below zero can still recover by adding earned time or removing time off.

**Approvals, clashes and API**
- **Overtime approval:** optionally, earned hours need a lead's sign-off before they count (section 6d).
- **Clash warnings and blackout dates:** a per-team limit of people off on one day, and freeze periods that warn or block bookings (6d).
- **Read-only API tokens** for dashboards and scripts (6d).

**Sign-in**
- **Microsoft Entra ID (Azure AD)** single sign-on. MFA is enforced by your tenant's Conditional Access policy.
- **Local email/password** accounts (optional, can be disabled). Passwords are bcrypt-hashed, minimum 10 characters, with brute-force lockout.
- Either or both methods can be enabled. Only users an admin has added can sign in, even if they authenticate successfully with Entra.

---

## 3. Architecture and requirements

| Item | Detail |
|---|---|
| Runtime | Node.js 26 (LTS) in the `node:26-slim` image, Express 5 |
| Storage | One SQLite file (`/data/toil.db`) on a Docker volume. Login sessions are stored in the same file |
| Frontend | One static HTML page plus one script file (`/app.js`) served by the app; no build step, no CDN or external requests. The fonts (Inter and Space Grotesk) are bundled and self-hosted |
| Container | Runs as non-root user `node`, listens on port 3000 inside the container, health check on `/healthz` |
| Scale | Designed for **one instance** (SQLite). Suitable for hundreds of users; not for multi-replica deployment |
| Host | Linux with Docker Engine 20.10+ and Docker Compose v2 (`docker compose`). About 150 MB RAM and ~200 MB disk for the image |
| Network (runtime) | Inbound HTTPS from users. Outbound HTTPS from the container to `login.microsoftonline.com` (Entra sign-in) and, for the Outlook holiday features, `graph.microsoft.com`; your mail server's host and port when SMTP is used; and `discord.com` (https, port 443) when Discord notifications are used |
| Network (build) | Docker Hub and the npm registry, if building the image on the target host |

---

## 4. Deployment

### 4.1 Get the image

Build on the server (simplest):

```bash
unzip toil-app.zip && cd TOIL
sudo docker build -t toil-tracker:latest .
```

Or build once and use a private registry (recommended for several environments):

```bash
docker build -t registry.example.com/toil-tracker:1.0 .
docker push registry.example.com/toil-tracker:1.0
# then set TOIL_IMAGE=registry.example.com/toil-tracker:1.0 in the deployment (Portainer stack),
# or change the image: line in the compose file
```

### 4.2 Create the settings file

```bash
cp .env.example .env
chmod 600 .env
```

Edit `.env` (see [Configuration reference](#5-configuration-reference)). Generate the session secret with `openssl rand -hex 32`. **Never commit `.env`**; it contains secrets.

### 4.3 Option A: Docker Compose with Caddy (HTTPS included) — recommended

Uses `docker-compose.https.yml` and `Caddyfile`. Only Caddy is published (ports 80/443); the app is not reachable directly.

In `.env` set:

```
BASE_URL=https://toil.example.com      # exactly what users type; no trailing slash
TOIL_HOST=toil.example.com             # same hostname or IP
TRUST_PROXY=1
```

Start:

```bash
sudo docker compose -f docker-compose.https.yml up -d
```

- **Public/internal DNS name with a real certificate:** delete the `tls internal` line from the `Caddyfile`. Caddy will obtain a Let's Encrypt certificate automatically (needs ports 80/443 reachable from the internet).
- **Private network:** keep `tls internal`. Caddy issues certificates from its own CA, so browsers warn until the root certificate is distributed to clients (for example by group policy):
  ```bash
  sudo docker cp toil-caddy:/data/caddy/pki/authorities/local/root.crt ./caddy-root.crt
  ```
- Alternatively, mount your organisation's certificate and key in the `Caddyfile` (`tls /path/cert.pem /path/key.pem`).

### 4.4 Option B: behind your existing reverse proxy / load balancer

Run the app only, bound to localhost or an internal network, and let your proxy terminate TLS:

```bash
sudo docker run -d --name toil-tracker --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v toil-data:/data --env-file .env toil-tracker:latest
```

In `.env` set `BASE_URL=https://<public-url>` and `TRUST_PROXY=1` (the number of proxy hops in front of the app). The proxy **must** forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`. Example nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### 4.5 Option C: Portainer

Paste `portainer-stack.yml` into **Stacks → Add stack → Web editor** and enter the variables from section 5 under *Environment variables*. The image must already exist on the host (or in a registry set via `TOIL_IMAGE`); the web editor cannot build it. Terminate TLS in front as in 4.4 (`HOST_PORT` sets the published port).

### 4.6 Plain HTTP (testing only)

`docker-compose.yml` publishes port 3000 without TLS. **Do not use this in production**: passwords and session cookies would be sent in clear text. The app prints a warning at startup when `BASE_URL` is not https.

### 4.7 Verify

```bash
sudo docker ps                        # toil-tracker: Up (healthy)
sudo docker logs toil-tracker         # should show only: TOIL Tracker running
curl -k https://<host>/healthz        # prints: ok
```

---

## 5. Configuration reference

All configuration is by environment variables (`.env` file, `--env-file`, or Portainer variables).

| Variable | Required | Default | Description |
|---|---|---|---|
| `BASE_URL` | Yes | none | Public URL users browse to, e.g. `https://toil.example.com`. Must match exactly. Must be `https://` in production (controls the Secure cookie flag and HSTS) |
| `SESSION_SECRET` | Yes | none | Random string used to sign session cookies: **at least 16 characters (the app refuses to start with less, or with an obvious placeholder) and ideally 32 or more**. Generate with `openssl rand -hex 32`. Changing it signs everyone out |
| `ADMIN_EMAILS` | Yes (first run) | none | Comma-separated emails. Accounts that do not exist yet are created as admins. Existing accounts are only promoted and reactivated when **no active admin exists** (lockout recovery); a deliberate demotion or removal is never undone by a restart |
| `AUTH_LOCAL` | No | off | Set `true` to enable email/password login |
| `ADMIN_PASSWORD` | No | none | First-run password for admins who have none (needs `AUTH_LOCAL=true`). **Remove after first start** |
| `AUTH_AZURE` | No | on if `CLIENT_ID` set | Set `false` to disable Entra sign-in |
| `TENANT_ID` | If Entra | none | Directory (tenant) ID |
| `CLIENT_ID` | If Entra | none | Application (client) ID |
| `CLIENT_SECRET` | If Entra | none | Client secret *value* (not the secret ID). Note its expiry date |
| `TRUST_PROXY` | If proxied | off | Set to `1` (hops) **only** when a reverse proxy is in front. Leave blank if the app is reachable directly, otherwise people can spoof their IP address and bypass the login lockout |
| `TOIL_HOST` | Compose/Caddy | none | Hostname or IP for the Caddy site address (used only by `docker-compose.https.yml`) |
| `PORT` | No | `3000` | Port inside the container |
| `DB_PATH` | No | `/data/toil.db` | SQLite file location (keep on the volume) |
| `SMTP_HOST` | No | none | Your mail server. Setting it turns on SMTP email (section 6b). Leave empty to turn it off |
| `SMTP_FROM` | If SMTP | none | The sender address, a plain email such as `toil@company.com` |
| `SMTP_SECURE` | No | `starttls` | `starttls` (port 587), `tls` (implicit TLS, port 465) or `none` (port 25, trusted internal relay only, no login) |
| `SMTP_PORT` | No | by mode | Override the port |
| `SMTP_USER`, `SMTP_PASS` | No | none | Login for the mail server. Set both or neither; a login is refused with `SMTP_SECURE=none` |
| `SMTP_FROM_NAME` | No | app name | Name shown after "<person> via" |
| `SMTP_BATCH` | No | `50` | Recipients per message (the team goes out in BCC batches of this size) |
| `SMTP_INSECURE_TLS` | No | `false` | `true` skips certificate checks, for an internal server with a self-signed certificate. Avoid if you can |
| `GRAPH_BASE` | No | `https://graph.microsoft.com/v1.0` | Microsoft Graph address. **For automated testing only; leave unset in production** |

---

## 6. Microsoft Entra ID (Azure AD) sign-in and MFA

1. **Entra admin centre → Applications → App registrations → New registration.** Name it (for example "TOIL Tracker"), supported account types: *this organizational directory only*.
2. Add a **Web** redirect URI: `<BASE_URL>/auth/callback` (for example `https://toil.example.com/auth/callback`). Entra only allows plain http for localhost.
3. **Certificates & secrets → New client secret.** Copy the **Value** immediately into `CLIENT_SECRET`. Diarise the expiry; when it expires, sign-in stops until the secret is replaced.
4. Copy **Application (client) ID** and **Directory (tenant) ID** into `CLIENT_ID` and `TENANT_ID`.
5. Sign-in itself requests only the `openid`, `profile` and `email` scopes. The **Holidays** features that use Outlook additionally need two **delegated** Microsoft Graph permissions: **Mail.Send** and **MailboxSettings.ReadWrite** (*API permissions → Add a permission → Microsoft Graph → Delegated permissions*). They are requested **per user, and only when that person presses "Connect Outlook"**, using the same redirect URI as sign-in (nothing extra to register). Depending on your tenant's consent settings, people can approve this themselves, or an admin must click **Grant admin consent** for the organisation. If you do not want these features, simply do not add the permissions. The app only ever sends mail as the signed-in person, and only when they press Send.
   - The Outlook access token is held **in server memory only** (never in the database and never sent to the browser). It lasts about an hour and is discarded at logout or restart, after which the person presses Connect Outlook again.
   - Emails go to the addresses stored in this app, which are the sign-in emails. If your organisation's sign-in name differs from the primary mailbox address, make sure the address stored here is a valid mailbox address.
6. **MFA:** the application does not prompt for MFA itself. Create a **Conditional Access policy** targeting this application with *Require multifactor authentication*. All Entra sign-ins then follow your tenant policy.
7. Optional: on the matching **Enterprise application**, enable *Assignment required* to restrict who can authenticate at all.
8. Users are matched by **email / user principal name** on their first sign-in. An admin must add each person in TOIL Tracker using the same address they sign in to Microsoft with. At that first sign-in the person's immutable Microsoft **object ID** is stored against their account, and from then on the account is recognised by that ID, so a re-used or renamed email/UPN cannot take over someone's TOIL account. If someone's Microsoft account is recreated, an admin uses **Unlink Microsoft** on the Users list so the new account can link.
9. Sign-in uses the authorisation-code flow with a random `state` value and PKCE (S256), and the tenant ID in the token is checked against `TENANT_ID` when that is a directory GUID.

> Local email/password accounts do **not** go through Entra, so they **bypass MFA**. Use them only where Entra is not possible (for example a break-glass admin), or disable them with `AUTH_LOCAL=false`.

---

### 6b. Email through SMTP (optional)

Use this when the organisation does not use Exchange or Microsoft 365, or when you want team emails to work for people who sign in with a password.

1. In `.env` set `SMTP_HOST`, `SMTP_FROM` and, if the server needs a login, `SMTP_USER` and `SMTP_PASS`. Pick `SMTP_SECURE` to match the server: `starttls` for port 587 (the default), `tls` for port 465, or `none` for an internal relay on port 25 that needs no login. Restart the container.
2. **Admin → Email** shows what is enabled and has a **Send a test email to me** button. Use it first.
3. People then see an option to send through the company mail server on the **Holidays** tab. With both Outlook and SMTP available, they choose each time.

How messages look and behave:
- They are sent from the shared `SMTP_FROM` address with the person as the display name and **Reply-To**, because a mail server will not let an application send as an individual. The person is in To (on the first message) and the team is in BCC. Large teams are sent in batches (`SMTP_BATCH`).
- They carry `Auto-Submitted: auto-generated` and `X-Auto-Response-Suppress` so recipients' out-of-office replies are not sent back.
- Recipients are always worked out on the server from the person's real teams, the text is escaped, subjects and names are stripped of line breaks, and the limits (5 per person per 24 hours, 400 recipients) apply exactly as for Outlook. A recipient the server refuses is counted and reported to the sender, and the rest are still delivered.
- **Make sure your mail server accepts mail from the sender address** and that SPF/DKIM/DMARC allow your relay to send for that domain.

Safety defaults: the certificate is **verified** unless you set `SMTP_INSECURE_TLS=true` (a loud warning is logged); a login is never sent over an unencrypted connection (the app switches SMTP off with a warning instead); credentials live only in `.env`, are never returned by the API, and never appear in the admin log. If the settings are invalid the app still starts, with SMTP off and the reason in the log.

### 6c. Discord notifications (optional)

Teams can get a message in their own Discord channel when people book time off or send a holiday notice. There is nothing to configure in `.env`: an admin sets it up per team in **Admin → Discord notifications**.

1. In Discord, open the team's channel settings, choose **Integrations → Webhooks → New Webhook**, and copy the webhook address (it looks like `https://discord.com/api/webhooks/<id>/<token>`).
2. In the app, open **Admin**, find the team under *Discord notifications*, paste the address, choose what to post, and press **Save**. Use **Send a test message** to check it.
3. Teammates who belong to a team with holiday notices turned on see a **Post to my team's Discord channel** option on the Holidays tab.

What can be posted (per team): time off booked, changed or cancelled; earned time logged (off by default); holiday notices; and manager corrections. People's **reasons and correction notes are not posted** unless an admin turns on *Include reasons and correction notes* for that team.

Behaviour and safety:
- The server posts to Discord, never the browser, so no Content Security Policy change is needed. The server must be able to reach `discord.com` on port 443.
- The webhook address is a secret (anyone holding it can post to the channel). It is **encrypted in the database** with a key derived from `SESSION_SECRET`, is never sent back to the browser (admins only see the webhook id and a masked token), and never appears in the admin log or the server log. **If you change `SESSION_SECRET`, the saved webhooks become unreadable and must be entered again** (the admin page says so).
- Only genuine Discord webhook addresses are accepted (`https://discord.com`, `discordapp.com`, `canary.discord.com` or `ptb.discord.com`, `/api/webhooks/<id>/<token>`, no query string). The feature cannot be pointed at other hosts or internal services, and redirects are refused.
- Messages never ping anyone: `allowed_mentions` is empty, and names, reasons and notes are stripped of line breaks and have markdown and `@` mentions neutralised.
- Posting happens in the background after the change is saved. If Discord is down, rate-limits or the webhook was deleted, the booking still succeeds and the admin page shows the last error for that team. Messages for a team are sent one at a time, and a Discord rate-limit reply is honoured once.
- Holiday posts follow the same limits as team emails: once per holiday unless the person confirms sending again, and at most 5 per person per 24 hours.

### 6d. Overtime approval, clash warnings and API tokens

**Overtime approval (off by default).** In **Admin → Settings** tick *Earned time needs a lead's approval*.
- Earned hours that people log for themselves are **pending**. They do not count in any balance, report or yearly report until a lead, director or admin approves them.
- Leads and directors see a **Waiting for your approval** card on the **Teams** tab. Admins see every team's queue. Declining needs a reason, which the person sees.
- Nobody can approve their own entry. If nobody else could approve (for example you are the only admin and have no team lead), the entry is approved straight away so nothing gets stuck.
- When the person edits a pending, approved or declined earned entry, it goes back to pending. A lead correcting someone's entry keeps its status. Earned time that a lead logs *for* someone else is approved immediately. Time off is never held for approval.
- Turning the setting off approves everything that is waiting. Every decision is written to the person's audit trail. If a team has Discord *Manager corrections* turned on, approvals and declines are posted there.

**Clash warnings and blackout dates.** In **Admin → Clash limits and blackout dates**:
- Set *Max people off on the same day* for a team (empty means no limit). When someone books time off that would take a day over the limit, they see a warning listing the days and can confirm or cancel. Confirming books it. Nothing is hidden from the lead, who can see all bookings.
- Add **blackout dates** (for example a release freeze) for all teams or one team. *Warn only* works like the clash warning. *Block bookings* refuses the person's own booking and cannot be confirmed past.
- Only a person's **own** bookings are checked. A lead or admin entering or correcting time on someone's behalf is never stopped, because they are making a deliberate decision. Earned time is never checked.

**Read-only API tokens.** Any signed-in person can create tokens under **My TOIL → API access**, up to 5 active at a time, each expiring in 30, 90 or 365 days. The token is shown once, and only a SHA-256 hash is stored.
- Send it as `Authorization: Bearer toil_...` (never in the URL). It works for `GET` only, on `/api/me`, `/api/reports`, `/api/reports/yearly`, `/api/teams`, `/api/teams/<id>/summary`, `/api/people/<id>/entries`, `/api/holidays/mine`, `/api/holidays/team` and `/api/approvals`. Everything else, including every change, is refused, and tokens cannot create sessions or other tokens.
- A token sees exactly what its owner can see. A token for a team lead can read their team's data, so treat tokens as passwords.
- A token stops working when it expires or is revoked, when its owner changes their password, when an admin resets that password, or when the owner is removed or deactivated. Admins can see all active tokens (name, owner, last used, expiry, never the token itself) and revoke any of them under **Admin → Active API tokens**. Creating and revoking tokens is recorded in the admin log.
- API requests are rate-limited to 300 per minute per token. Cross-origin browser access is not enabled, so use tokens from servers and scripts.

## 7. First run and user administration

1. Set `ADMIN_EMAILS` (and `ADMIN_PASSWORD` if using local login) and start the application.
2. Sign in as the admin. Remove `ADMIN_PASSWORD` from the environment and recreate the container.
3. **Admin → Teams:** create the teams.
4. **Admin → Add user:** enter email, full name, role, **country**, and tick the team(s). The country drives the person's public-holiday calendar; leave it unset if unknown. For local login, set an initial password and tell the user to change it (Change password in the header).
   - *Teammate* belongs to the ticked teams; *Team lead* and *Director* manage them; *Admin* sees everything and needs no team.
   - Each person has one role, applied to all their selected teams.
5. **Edit** on the Users list changes name, role and teams. **Unlink Microsoft** (shown for people who have signed in with Entra) clears the stored Microsoft account link. **Remove** deactivates the account immediately (existing sessions stop working) but **keeps all history**. Re-adding the same email restores it.
6. **Settings → Allow negative balances** controls whether people can take more time than they have banked.

---

## 8. Operations

**Health and logs**
- `GET /healthz` returns `ok` (the container health check uses it).
- Logs go to stdout: `sudo docker logs -f toil-tracker`.

**Backup** (the whole application state is one SQLite file). Take an online, consistent backup:

```bash
sudo docker exec toil-tracker node -e "require('better-sqlite3')('/data/toil.db',{readonly:true}).backup('/data/backup.db').then(()=>console.log('backup ok'))"
sudo docker cp toil-tracker:/data/backup.db ./toil-$(date +%F).db
sudo docker exec toil-tracker rm /data/backup.db
```

Schedule this (cron) and copy the file off the host. Treat backups as **sensitive**: they contain names, emails, TOIL records and password hashes.

**Restore**

```bash
sudo docker stop toil-tracker
sudo docker run --rm -v toil-data:/data -v "$PWD":/b alpine sh -c \
  'rm -f /data/toil.db-* && cp /b/toil-YYYY-MM-DD.db /data/toil.db && chown 1000:1000 /data/toil.db'
sudo docker start toil-tracker
```

(If using the compose files, the volume is named `toil-data`; with other project names, check `docker volume ls`.)

**Upgrade**
1. Take a backup.
2. Replace the project files with the new release, then `sudo docker build -t toil-tracker:latest .`
3. Recreate the container (`docker compose -f docker-compose.https.yml up -d --force-recreate`, or remove and re-run). A rebuilt image does not replace a running container on its own.
4. Database changes are applied automatically at startup and are additive. Users are signed out once.

**Rotate secrets:** changing `SESSION_SECRET` signs everyone out; replace `CLIENT_SECRET` before it expires.

**Data retention:** the application never hard-deletes users or audit rows. If you need erasure to meet a policy, it must be done directly in the database after a backup.

---

## 9. Security

**In place**
- All database queries are parameterised. Every route enforces permissions server-side, including access to other people's entries.
- Passwords hashed with bcrypt (cost 12) in a small pool of **worker threads**, so a flood of login attempts cannot stall the application; excess load is refused with HTTP 503. Generic login errors and dummy hashing for unknown accounts avoid account enumeration.
- Strict server-side input validation: hours must be real numbers (max 2 decimals), dates must be real calendar dates in range, text fields have length limits, and malformed values are rejected with 400.
- Every administrative action is written to the admin activity log; entry changes are written to the entry audit trail in the same database transaction as the change.
- Login lockout over a 15-minute window: 5 failures per IP+email, 20 per email, 30 per IP.
- Session cookie is `HttpOnly`, `SameSite=Lax`, 8-hour lifetime, regenerated at login, and over https it is a `__Host-` cookie (the browser then insists on `Secure`, `Path=/` and no `Domain`). Removing a user, resetting a password or changing your own password ends the affected sessions immediately (your current browser stays signed in when you change your own).
- **Cross-site request protection** beyond SameSite cookies: any state-changing request whose `Origin` is another site, or whose `Sec-Fetch-Site` is not same-origin, is refused with 403. `/logout` is POST-only, so another site cannot sign people out.
- Request limits: 600 per minute per signed-in user and 120 per minute per IP for signed-out visitors (plus the login lockouts above).
- Passwords are limited to 10 to 72 bytes, because bcrypt ignores anything past 72 bytes. A local password for a person who signs in with Microsoft needs explicit confirmation (it would let them skip MFA) and is recorded in the admin activity log as a separate event.
- Startup checks: the app refuses to start with a missing, short or placeholder `SESSION_SECRET`, and warns if it is under 32 characters.
- Response headers: HSTS (when https), a strict `Content-Security-Policy` (**scripts only from the app's own `/app.js`: no inline scripts, no inline event handlers and no `eval`**, so injected markup cannot run script; connections, forms, frames and objects are same-origin only; `X-Frame-Options: DENY`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, cross-origin isolation headers, `Cache-Control: no-store` on API and auth responses, and no `X-Powered-By`.
- Entra sign-in uses `state` and PKCE and binds each person to their Microsoft object ID.
- SMTP email (if enabled): the server certificate is verified by default, passwords are never sent unencrypted, the password is read only from the environment and never returned or logged, header injection is prevented by single-lining names and subjects, and the same recipient, rate and escaping rules apply as for Outlook.
- Discord webhooks: addresses are validated against fixed Discord hosts, encrypted at rest (AES-256-GCM), never returned by the API or written to logs, and messages carry no mentions and only escaped text.
- Outlook holiday features: the Microsoft Graph token is per user, held in memory only, never returned to the browser, and dropped at logout, expiry or when Microsoft rejects it. The holiday and its name always come from the server's own data, recipients are worked out on the server from the person's actual teams, message text is HTML-escaped, and abuse is limited (confirmation to resend, 5 team emails per person per 24 hours, 400 recipients per message).
- Container runs as non-root. `.env` is excluded from the image.
- Node 26 LTS base image (`node:26-slim`). Node 20 reached end-of-life in April 2026 and Node 24 moved to maintenance in October 2026.

**Operational requirements**
- Serve over HTTPS only. Restrict access to your corporate network or VPN where possible.
- Set `TRUST_PROXY` only when a proxy is genuinely in front.
- Protect `.env`, backups and the Docker socket; anyone with Docker access on the host can read the environment and the database.
- Keep the base image updated (rebuild periodically) and review `npm audit` output (0 known vulnerabilities at release, and every direct dependency was on its latest version in December 2026).
- **Container hardening (recommended).** The compose and Portainer files already set these on the app container; when using plain `docker run`, add the same flags:
  ```
  sudo docker run -d --name toil-tracker --restart unless-stopped --network toil-net --network-alias toil \
    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
    --pids-limit 256 --memory 512m \
    -v toil-data:/data --env-file .env toil-tracker:latest
  ```
  The app only writes to `/data` and `/tmp`, so a read-only root file system and no capabilities are enough. The same flags are now in all three compose/stack files (Caddy keeps only the one capability it needs to listen on ports 80/443). Before release the app was run as an unprivileged user with a read-only code directory, no capabilities and no-new-privileges, and sign-in and booking worked; the Docker flags themselves were not run on a Docker host, so verify with the commands below after deploying.

  Check they are active:
  ```
  sudo docker inspect toil-tracker --format 'readonly={{.HostConfig.ReadonlyRootfs}} caps_dropped={{.HostConfig.CapDrop}} secopt={{.HostConfig.SecurityOpt}} user={{.Config.User}}'
  sudo docker exec toil-tracker sh -c 'touch /app/x 2>&1; id'
  ```
  Expect `readonly=true`, `[ALL]`, `no-new-privileges:true`, `user=node`, and "Read-only file system" for the `touch`.

See [Known limitations](#11-known-limitations) for security items still open in this release.

---

## 10. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Sign-in appears to work but returns to the login page | `BASE_URL` is https but `TRUST_PROXY` is not set (or the proxy is not sending `X-Forwarded-Proto`). Set `TRUST_PROXY=1` and recreate |
| "Not signed in" after login over http while `BASE_URL` is https | Browser reached the app over http. Use the https URL |
| Entra error about redirect URI | The registered URI must exactly equal `<BASE_URL>/auth/callback` |
| "Your account has not been added" after Entra login | Admin has not added that email/UPN in the Users tab |
| "Server busy. Please try again shortly." (HTTP 503) | Many password checks arrived at once and the queue was full. It clears by itself; repeated occurrences suggest a login flood, so check the source in the proxy logs |
| "linked to a different Microsoft account" | The person's Microsoft account was recreated. An admin clicks **Unlink Microsoft** on their row, then the person signs in again |
| "Sign-in session expired or invalid" | The Microsoft sign-in took longer than 10 minutes, was opened in another browser, or was replayed. Start again from the login page |
| Connect Outlook says approval is needed | The tenant does not allow users to consent. An admin grants consent for **Mail.Send** and **MailboxSettings.ReadWrite** on the app registration |
| "That Microsoft account does not match your account in this app" | The person signed in to Microsoft with a different account than the one stored for them. Use the account whose email matches, or ask an admin to correct it |
| "Could not reach Microsoft 365 from the server" | The container cannot reach `graph.microsoft.com` over HTTPS. Check firewall and proxy rules |
| "Access is denied" when sending or setting the auto-reply | The person has no Exchange Online mailbox, or consent was withdrawn. They press **Reconnect Outlook** |
| "Cross-site request refused" (403) on every save or sign-in | A proxy is rewriting the `Host` header, so it no longer matches the page's address. Make the proxy pass the original `Host` (Caddy does by default) and set `BASE_URL` to the public address |
| "Too many requests. Please slow down." (429) | More than 600 requests a minute from one signed-in user, or 120 from one signed-out IP. Behind a proxy, check `TRUST_PROXY=1` is set, otherwise everyone looks like the same IP |
| The container exits at start with a `SESSION_SECRET` message | The secret is missing, shorter than 16 characters or a placeholder. Set a random one: `openssl rand -hex 32` |
| Everyone was signed out after an upgrade | Expected when the session cookie name or secret changes; people just sign in again |
| No admin can sign in | If another admin exists, they reset the password on the Users tab. If none can: set `ADMIN_EMAILS` to the intended account, clear its password with `sudo docker exec toil-tracker node -e "require('better-sqlite3')('/data/toil.db').prepare(\"update users set password_hash=null, role='admin', active=1 where email=?\").run('you@company.com')"`, then restart with `ADMIN_PASSWORD` set (and remove it afterwards) |
| SMTP test says the certificate is not trusted | The mail server uses a certificate your server does not trust. Use a trusted certificate (best), or for an internal server only set `SMTP_INSECURE_TLS=true` |
| SMTP shows as not configured although you set it | The log says why (look for `SMTP email is disabled`): a missing or invalid `SMTP_FROM`, only one of `SMTP_USER` and `SMTP_PASS`, or a login with `SMTP_SECURE=none` |
| Team emails are accepted but never arrive | The mail server may be filtering the sender. Check SPF/DKIM/DMARC for the `SMTP_FROM` domain and the server's logs |
| Discord test says the webhook no longer exists | The webhook was deleted in Discord. Create a new one and save its address again |
| Discord shows "unreadable, enter it again" | `SESSION_SECRET` was changed after the webhook was saved. Paste the webhook address again |
| Nothing is posted to Discord | Check the team has a webhook, that the event is ticked, and the **Last post** line for the team. The server must reach `discord.com:443` |
| Too many attempts message | Lockout window (15 minutes) reached; wait, or restart the container to clear it |
| Changes to the Dockerfile or code not visible | Image rebuilt but container not recreated. Remove and recreate the container |
| Port already in use | Another service holds 80/443/3000. Check `sudo ss -tlnp` and change `HOST_PORT`/ports |
| Caddy shows certificate warning | Expected with `tls internal` until the Caddy root CA is trusted on clients |
| `docker build` fails at `npm ci` with node-gyp errors | The Dockerfile must keep `--ignore-scripts` (the SQLite module ships a prebuilt binary and the slim image has no compiler) |
| Cannot write to database after a manual restore | File ownership. It must be owned by uid 1000 (`chown 1000:1000 /data/toil.db`) |

---

## 11. Known limitations

**Functional**
- Single instance only (SQLite). No high-availability or multi-replica deployment.
- Notifications are team emails (through Outlook or SMTP), Discord posts and Outlook automatic replies. There are no Teams notifications and no Outlook calendar entries yet. Discord posts are one-way: there is one webhook per team, no threads, and nothing is retried after a failure beyond a single rate-limit retry. SMTP mail comes from a shared address (replies go to the person), SMTP cannot set an automatic reply, and the app does not track bounces beyond recipients refused at send time.
- Public holidays are nationwide, by country. Regional or state holidays, company-specific days and half-days are not included, and only an admin can change a person's country.
- Holiday data comes from a community-maintained library and should be spot-checked for the countries you rely on; update the `date-holidays` package periodically by rebuilding the image.
- The Outlook features work only for people who sign in with Microsoft and have an Exchange Online mailbox. The connection lasts about an hour, and a server restart ends it for everyone.
- Approval covers earned time only. There is no approval flow for time off, no CSV/Excel export of raw data (the yearly report has CSV) and no expiry of banked hours.
- Clash limits count people off on a day, not hours, and half days count as a whole person. Tokens are read-only and cannot be limited to fewer endpoints than the list above.
- Users are provisioned manually; there is no automatic provisioning or Entra group-to-role mapping.
- One role per person across all their teams.
- Date limits (2026–2100) are constants in `server.js` and the form fields.

**Security: what remains** (everything rated medium or higher in the internal code review is fixed)
- Styles: the Content-Security-Policy allows inline `style` attributes (scripts are strict). That cannot run code, but it is a weaker setting than a fully strict policy.
- Local accounts are password-only, with no second factor, and they bypass Entra MFA. Keep them to a few named accounts, or set `AUTH_LOCAL=false`. There is no check against lists of breached passwords, only the 10 to 72 byte length rule.
- API tokens give read access until they expire (at most 1 year). Keep the expiry short for anything that is not essential, revoke tokens you no longer use, and note that a token for a lead or admin can read everything that person can.
- Sessions have an 8-hour absolute lifetime and no idle timeout.
- Login lockouts and request limits are held in memory, so they reset when the container restarts, and they assume a single instance.
- The audit trail and the admin activity log live in the same database as everything else. They are append-only through the application, but anyone with direct database access could alter them, so protect and back up the database file.
- The container hardening flags are recommended but not enforced by the application.
---

## 12. Production go-live checklist

- [ ] Image built (or pulled from the registry) and tagged; Node 26 base image
- [ ] `.env` created with a strong `SESSION_SECRET` (32+ random characters); file permissions `600`; not in source control
- [ ] HTTPS in place with a certificate trusted by clients; `BASE_URL` is the https URL
- [ ] `TRUST_PROXY=1` set **only** if behind a proxy; direct access to port 3000 blocked at the firewall
- [ ] Entra app registered, redirect URI correct, client secret expiry diarised, Conditional Access (MFA) policy applied
- [ ] `AUTH_LOCAL` disabled, or restricted to a small number of named accounts
- [ ] `ADMIN_PASSWORD` removed after first login; at least two admins exist
- [ ] Teams created and users added with correct roles
- [ ] Container shows `Up (healthy)`; logs show no warnings
- [ ] If Discord is used: test message received in each channel, webhook channels limited to the people who should see time-off information, reasons not included unless intended
- [ ] If SMTP is used: test email received, certificate verified (`SMTP_INSECURE_TLS` off), `SMTP_FROM` allowed by SPF/DKIM/DMARC
- [ ] Container hardening flags applied (`--read-only`, `--cap-drop ALL`, `no-new-privileges`) and tested
- [ ] Backup scheduled, copied off-host, and a restore tested
- [ ] Monitoring on `https://<host>/healthz` (for example Uptime Kuma)
- [ ] Access restricted to the corporate network/VPN where possible (see section 11 for the remaining low-severity items)

---

## 13. Data model

SQLite tables (created and migrated automatically at startup):

| Table | Purpose |
|---|---|
| `users` | Email, name, role (`member` or `admin`), country (ISO code), password hash (local login only), linked Microsoft object ID, active flag |
| `teams` | Team names and the optional limit of people off on one day |
| `team_members` | Which users are teammates of which teams |
| `team_managers` | Which users manage which teams, with title (`lead` or `director`) |
| `entries` | TOIL records: user, date, hours, type (`earned`/`taken`), reason, status (`approved`/`pending`/`declined`), who decided and when. The view `entries_ok` holds the approved rows that count towards balances |
| `blackouts` | Blackout dates: team (empty for all teams), from, to, name, mode (`warn`/`block`) |
| `api_tokens` | Read-only API tokens: owner, name, SHA-256 hash, first characters, last used, expiry, revoked flag |
| `audit` | Immutable history of entry changes: actor, owner, action, before/after JSON, note, UTC timestamp |
| `admin_log` | History of administrative actions: actor, action, details (JSON, no secrets), UTC timestamp |
| `branding` | The uploaded logo image (single row) |
| `holiday_notices` | Record of team emails and auto-replies sent from the Holidays tab (who, which holiday, when, number of recipients). No message text is stored |
| `settings` | Admin settings (for example `allow_negative`) |
| `sessions` | Login sessions (cookie-based, 8-hour expiry) |

Dates are stored as plain `YYYY-MM-DD`; audit timestamps are UTC. The browser's local date is used for "today" in reports.

---

## 14. Files in this package

| File | Purpose |
|---|---|
| `server.js`, `public/index.html`, `public/app.js` | The application: backend, page shell and front-end code |
| `public/fonts/` | Self-hosted Inter and Space Grotesk fonts, with their licence text |
| `package.json`, `package-lock.json` | Dependencies (pinned) |
| `Dockerfile`, `.dockerignore` | Container image |
| `docker-compose.https.yml`, `Caddyfile` | Production stack: app plus HTTPS proxy |
| `docker-compose.yml` | App only, plain http (testing) |
| `portainer-stack.yml` | Stack definition for Portainer |
| `.env.example` | Template for the settings file |
| `LICENSE` | GNU General Public License v3 (GPL-3.0-or-later) |
| `.github/`, `SECURITY.md`, `.hadolint.yaml`, `.gitignore` | CI security scans, Dependabot, vulnerability policy and repository hygiene |
| `scripts/pin-base-image.sh` | Pins the Dockerfile base image to a digest (run once on a machine with Docker) |
| `README.md`, `docs/` | Project overview with screenshots, and this guide |

---

## 15. Third-party notices

TOIL Tracker itself is licensed under the GNU GPL v3 or later (see `LICENSE`). The notices below are for components it uses.

Public-holiday data and rules are provided by the open-source [`date-holidays`](https://github.com/commenthol/date-holidays) library. Its code is ISC-licensed and its holiday data is licensed **CC BY-SA 4.0**. The library is installed as a normal dependency and is not modified.

The interface fonts, [Inter](https://github.com/rsms/inter) and [Space Grotesk](https://github.com/floriankarsten/space-grotesk), are licensed under the SIL Open Font License 1.1. The licence text is in `public/fonts/LICENSES.txt`.

[Nodemailer](https://nodemailer.com) (licence: MIT-0) is used to send email through SMTP.
