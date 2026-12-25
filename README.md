<div align="center">

# TOIL Tracker

**Bank the hours you work out of hours. Take them back when you need them. Keep your team in the loop.**

A self-hosted web app for tracking Time Off In Lieu, with teams, managers, audit trail, reports, public holidays and Microsoft 365 or SMTP email.

![Node 26](https://img.shields.io/badge/node-26-339933?logo=node.js&logoColor=white)
![Docker](https://img.shields.io/badge/docker-ready-2496ED?logo=docker&logoColor=white)
![SQLite](https://img.shields.io/badge/storage-SQLite-003B57?logo=sqlite&logoColor=white)
![License: GPL v3](https://img.shields.io/badge/license-GPLv3-blue)
![npm audit](https://img.shields.io/badge/npm%20audit-0%20vulnerabilities-brightgreen)

<img src="docs/screenshots/dashboard.png" alt="TOIL Tracker dashboard showing available balance, time off booking form, next holiday, remaining hours chart and recent activity" width="900">

</div>

---

## Why

Spreadsheets of banked hours go stale, nobody can see who is off, and corrections vanish without a trace. TOIL Tracker gives each person a live balance, gives managers a view of their teams, and keeps an audit trail of every change.

## Features

**For everyone**
- Log **earned** hours and book **time off**, including multi-day ranges (one entry per day, weekends skipped if you like). A reason is optional for time off.
- A live balance, a "coming up" list and a **remaining hours** chart that projects booked future time off.
- Edit or delete your own entries.
- Public holidays for your country, with a one-click **Notify my team** email, a **Discord** post and an Outlook **automatic reply**.

**For team leads and directors**
- A dashboard for each of their teams, with earned, taken and balance per person.
- Make **corrections** on a teammate's behalf. Every correction needs a note and is recorded in the audit trail.
- A team holiday calendar showing who is off, across countries.
- **Overtime approval:** an admin can require a lead's sign-off before earned hours count. Leads see a queue, approve or decline with a reason, and nobody can approve their own time.
- **Clash warnings and blackout dates:** teams can have a limit on how many people are off on the same day, and admins can add freeze periods that warn or block bookings.
- **Read-only API tokens:** create a token for a dashboard or script. Tokens can only read, expire, and can be revoked at any time.
- **Discord notifications:** each team can post to its own channel when time off is booked, changed or cancelled, when earned time is logged, on holiday notices and on manager corrections. Reasons are never posted unless an admin turns that on.

**For admins**
- Create users with a **name, country, role** (teammate, team lead, director or admin) and **teams** in one step. A person can belong to several teams, and a team can have several managers.
- Reports by month, remaining balance and **yearly** (per person or team, CSV or print to PDF), including carry-over.
- Settings: allow or block negative balances, require approval for earned time, per-team clash limits, blackout dates, a list of all API tokens, custom **app name and logo** on the login screen, email status and test, and a **Discord webhook** per team.
- A full admin log of sensitive changes.

**Sign-in**
- **Microsoft Entra ID (Azure AD)** with Conditional Access for MFA, and/or **local email and password**. Use either or both.

## Screenshots

| Sign in | Teams |
|---|---|
| <img src="docs/screenshots/login.png" alt="Login screen with custom name and logo"> | <img src="docs/screenshots/teams.png" alt="Team view with earned, taken and balance per person"> |

| Reports | Yearly report |
|---|---|
| <img src="docs/screenshots/reports.png" alt="Reports with earned versus taken per month"> | <img src="docs/screenshots/yearly.png" alt="Yearly report with opening and closing balance, CSV and print"> |

| Holidays | Admin |
|---|---|
| <img src="docs/screenshots/holidays.png" alt="Public holidays and team holiday calendar"> | <img src="docs/screenshots/admin.png" alt="Admin settings, branding and email"> |

<details>
<summary>User management</summary>

<img src="docs/screenshots/users.png" alt="Users table with role, country and teams">

</details>

*Screenshots use made-up demo data.*

## Quick start

You need Docker. The app is a single container with a SQLite database on a volume.

```bash
# 1. Build the image
sudo docker build -t toil-tracker:latest .

# 2. Create your settings
cp .env.example .env
#    Set at least: BASE_URL, SESSION_SECRET, ADMIN_EMAILS, ADMIN_PASSWORD
#    Generate a secret with:  openssl rand -hex 32

# 3. Run it (hardened)
sudo docker run -d --name toil-tracker --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --pids-limit 256 --memory 512m \
  -v toil-data:/data --env-file .env toil-tracker:latest

# 4. Check it
curl http://127.0.0.1:3000/healthz        # prints: ok
```

Sign in with an email from `ADMIN_EMAILS` and the `ADMIN_PASSWORD` you set, then create teams and users under **Admin**. Change that password afterwards.

> Put a reverse proxy with **HTTPS** in front before real use. `docker-compose.https.yml` and the `Caddyfile` give you the app plus automatic HTTPS in one stack. Set `TRUST_PROXY=1` when a proxy is in front.

Prefer Compose or Portainer? Use `docker-compose.yml`, `docker-compose.https.yml` or `portainer-stack.yml`. The step-by-step instructions are in the [Admin guide](docs/ADMIN-GUIDE.md#4-deployment).

## Configuration

Everything is configured through environment variables (see `.env.example`).

| Setting | Purpose |
|---|---|
| `BASE_URL` | Public address people use, for example `https://toil.company.com` |
| `SESSION_SECRET` | Random secret, at least 16 characters (32 or more recommended) |
| `ADMIN_EMAILS`, `ADMIN_PASSWORD` | First administrator(s). Used to seed and recover access |
| `AUTH_LOCAL`, `AUTH_AZURE` | Turn local and Microsoft sign-in on or off |
| `TENANT_ID`, `CLIENT_ID`, `CLIENT_SECRET` | Entra ID app registration |
| `SMTP_HOST`, `SMTP_FROM`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Optional team emails through your own mail server |
| `TRUST_PROXY` | Set to `1` only when a reverse proxy is in front |

The full table is in the [Admin guide](docs/ADMIN-GUIDE.md#5-configuration-reference).

### Microsoft 365, email and Discord

- **Microsoft Entra ID:** register an app, add the redirect URI, and set the three IDs. MFA is enforced by your Conditional Access policy. Local accounts do not go through MFA, so use them for a break-glass admin or when you do not use Entra. See [section 6](docs/ADMIN-GUIDE.md#6-microsoft-entra-id-azure-ad-sign-in-and-mfa).
- **Outlook:** people who sign in with Microsoft can send the team notice from their own mailbox and set an automatic reply.
- **SMTP:** works for everyone, including local-login users, and needs no Exchange. Mail is sent from one shared address ("Sam Taylor via Acme TOIL") with Reply-To set to the person. Automatic replies need Outlook. Test it from **Admin → Email**.
- **Discord:** set a webhook per team in **Admin → Discord notifications**, with no `.env` settings. The address is stored encrypted and never shown again, and messages never ping anyone. See [section 6c](docs/ADMIN-GUIDE.md#6c-discord-notifications-optional).

## Security

Security was the first priority, and the details are in the [Admin guide](docs/ADMIN-GUIDE.md#9-security).

- Strict Content Security Policy with no inline scripts, sign-in with state and PKCE, tenant checks and object-ID binding.
- Hardened sessions (`__Host-` cookie over HTTPS), cross-site request refusal, rate limits and sign-in lockouts.
- Password hashing runs in worker threads, so floods of bad logins cannot freeze the app.
- API tokens are stored only as SHA-256 hashes, work only for `GET` on a short list of read endpoints, never in a URL, and stop when their owner's password changes or the owner is removed.
- Strict file sniffing for logos (SVG refused), escaped output, header-injection-safe email, and Discord webhooks that are validated, encrypted at rest and never echoed back.
- Container runs as an unprivileged user with a read-only filesystem, no capabilities and `no-new-privileges`.
- `npm audit` reports 0 known vulnerabilities at release. CI re-checks on every push and weekly with npm audit, OSV-Scanner, Gitleaks, Semgrep, CodeQL, Hadolint and Trivy, plus a weekly OWASP ZAP scan of the running app. Dependabot keeps packages, the base image and the CI actions current. See [SECURITY.md](SECURITY.md) to report a vulnerability.

This is an internal tool that has not had an independent penetration test. Review the [known limitations](docs/ADMIN-GUIDE.md#11-known-limitations) and the [go-live checklist](docs/ADMIN-GUIDE.md#12-production-go-live-checklist) before exposing it.

## Tech

Node.js 26 (LTS), Express 5, SQLite (better-sqlite3), MSAL Node, Nodemailer, and [date-holidays](https://github.com/commenthol/date-holidays) for public holidays. The front end is plain JavaScript with self-hosted fonts and no build step, and it makes no external requests.

## Documentation

- [Admin guide](docs/ADMIN-GUIDE.md): deployment, configuration, Entra setup, SMTP, operations and backups, security, troubleshooting, data model.

## Project layout

```
server.js            Backend (API, auth, reports, email)
public/              Front end (index.html, app.js, fonts)
Dockerfile           Container image
.github/             CI security workflows and Dependabot
scripts/             Helper scripts (pin the base image digest)
SECURITY.md          How to report a vulnerability
docker-compose*.yml  Compose stacks (plain, or with Caddy HTTPS)
portainer-stack.yml  Portainer stack
Caddyfile            HTTPS reverse proxy
.env.example         Settings template
docs/                Admin guide and screenshots
```

## Licence

TOIL Tracker is free software, released under the **GNU General Public License v3.0 or later** (GPL-3.0-or-later). You can use, study, change and share it, and if you distribute a modified version you must do so under the same licence with its source. The full text is in [LICENSE](LICENSE).

The bundled fonts (Inter, Space Grotesk) are under the SIL Open Font License, and the npm dependencies keep their own licences, all of which are compatible with the GPL. See `public/fonts/LICENSES.txt` and the [third-party notices](docs/ADMIN-GUIDE.md#15-third-party-notices).

This program is distributed in the hope that it will be useful, but **without any warranty**, without even the implied warranty of merchantability or fitness for a particular purpose.
