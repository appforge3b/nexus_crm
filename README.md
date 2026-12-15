# NEXUS — Sales Intelligence Command Center

> *"Not a CRM. A cockpit."*

NEXUS is an ultra-fast, zero-runtime-dependency sales command center built with pure web standards (Vanilla HTML, CSS, and modern JavaScript). It departs from generic spreadsheets and dull grey enterprise tables to deliver a dark, glassmorphic cockpit inspired by Bloomberg terminals, mission control rooms, and tactical HUDs.

---

## 🌟 Table of Contents
- [Executive Overview](#-executive-overview)
- [📖 User Guide](docs/USER_GUIDE.md) *(for team members: settings, daily workflow, shortcuts, backups and Excel)*
- [✉️ Email Sending Guide](docs/EMAIL_SENDING_GUIDE.md) *(for everyone who sends campaign email: mailboxes, daily limits, writing, replies and staying out of spam)*
- [🛠️ Operator Guide](docs/OPERATOR_GUIDE.md) *(for super admins and workspace owners: the two sites, creating workspaces, data from before sign-in)*
- [Key Business Scenarios](#-key-business-scenarios)
- [Feature Walkthrough](#-feature-walkthrough)
- [Technical Architecture](#-technical-architecture)
- [Data Storage & Isolation](#-data-storage--isolation)
- [Multi-Tenant Workspaces & Google Sign-In](#-multi-tenant-workspaces--google-sign-in)
- [Deployment & Environments](#-deployment--environments) *(including [Staging](#staging))*
- [Migrating the Original scrm Data](#-migrating-the-original-scrm-data)
- [Local Development & Testing](#-local-development--testing)
- [Secret & Config Management (Infisical)](#-secret--config-management-infisical)

---

## 🎯 Executive Overview

Traditional CRMs often hinder sales momentum: sluggish page reloads, heavy client-side bundles, complex database roundtrips, and clunky interfaces. 

NEXUS is designed for speed and clarity:
- **Zero Runtime Dependencies:** Pure modern ES modules, native Canvas 2D charts, and CSS variables. Loads instantly with a negligible footprint.
- **Tactical Daily Focus:** Opens directly to **The Briefing**, a morning mission control highlighting high-probability deals, immediate follow-ups, and pipeline velocity.
- **Works Offline, Syncs Online:** Every screen reads from a validated local copy, so it stays instant and keeps working without signal. In the business app, changes queue up and sync to the server when you reconnect. Full JSON export and import are always available.
- **One App, Many Companies:** The business app at `nexus.snilld.in` is multi-tenant. Each company is a private workspace (a *tenant*, identified by its `tenant_id`), people sign in with their Google account, and workspaces are invite-only. The public demo at `demo.nexus.snilld.in` stays a sign-in-free sandbox with sample data.

---

## 💼 Key Business Scenarios

### 1. B2B Deal Pipeline & Opportunity Management
Track complex multi-stage enterprise sales opportunities from initial contact through formal closing:
- Visual stages: `Prospect` ➔ `Qualified` ➔ `Proposal` ➔ `Negotiation` ➔ `Closing` ➔ `Won` / `Lost`.
- Drag/step deals forward with automated conversion calculations.
- Backward-move safeguards and structured lost-reason capture to identify sales friction.

### 2. High-Touch Account Management & Customer HQ
Maintain relationships after deals close:
- Dedicated **Customer HQ** for tracking customer accounts, lifetime value (LTV), active contracts, and order history.
- Relationship health scores (0–100) calculated dynamically based on interaction frequency, deal values, and recency.

### 3. Action-Driven Sales Execution (The Chronicle)
Log every customer interaction in seconds without leaving the keyboard:
- Calls, meetings, emails, WhatsApp messages, status changes, and tactical notes.
- Quick-log shortcut actions with timestamped chronological timeline views.
- Deep bi-directional linking between contacts, companies, deals, and activity logs.
- **Next steps:** plan the next move ("Present GTM deck", "Follow up") against a date. The Chronicle opens on **Today**; scroll up for what's coming, scroll down for the past.

### 4. Multi-Stakeholder Selling
Enterprise deals involve several people, so NEXUS models them explicitly:
- **Companies** are first-class records with their own panel, people, deals, and history.
- Every deal carries a list of **stakeholders** with roles (Decision maker, Champion, Influencer, Finance, Technical, User, Blocker) and one primary contact.

### 5. Reach Customers in One Tap
- **Compose** a message from any contact, deal, company, customer, or next step, then **send it on WhatsApp** with the person preselected. The message is saved to the Chronicle automatically.
- **Call** opens a choice of phone dialler or WhatsApp call. When you come back to NEXUS, it offers to log the call with the duration filled in.
- **Voice notes** on mobile: tap the mic, speak, and the note is transcribed to text and stored with a timestamp against the right contact.

### 6. Revenue Forecasting & Pipeline Analytics (The Radar)
Executive-level visibility into pipeline health and conversion dynamics:
- Interactive Canvas 2D visualizations: sales funnel drop-offs, revenue heatmap, stage velocity, and win/loss breakdowns. The revenue forecast is on the Briefing.
- Configurable date range filters (`This Month`, `Last 3 Months`, `Last 6 Months`, `This Year`, `All Time`, or Custom).

---

## 🖥️ Feature Walkthrough

| Module | Route | Description |
|---|---|---|
| **The Briefing** | `#briefing` | Daily mission dashboard: active pipeline value, monthly win rate, priority alert cards, the **Up Next** agenda of planned steps, and live activity streams. |
| **The Pipeline** | `#pipeline` | Visual sales Kanban board with stage filtering, value thresholds, priority chips, stakeholder avatars, next-step chips, and quick deal creation drawers. |
| **The Roster** | `#roster` | **People** and **Companies** directories with status filters, custom tags, relationship health scores, and one-tap Message and Call actions. |
| **The Chronicle**| `#chronicle`| Two-way timeline anchored on Today: planned steps above, history below, with infinite scrolling, type and status filters, Mark done, and one-click rescheduling. |
| **The Radar** | `#radar` | Custom-rendered Canvas analytical charts: conversion funnel, revenue heatmap (value won per day, last six months), stage velocity, and win/loss. |
| **Customer HQ** | `#customers`| Post-sale account hub showing the company's people, customer status, order logs, total lifetime value, and order placement. |
| **Outreach** | `#outreach` | Work a large lead list: the **Leads** grid with filters and saved views, the daily **Queue** of steps due, **Replies** (business app), **Campaigns** with waves, and **Import**. Key 7. See the [Email Sending Guide](docs/EMAIL_SENDING_GUIDE.md). |
| **Settings** | `#settings` | Customization for user profile, currency symbol (free text, up to 4 characters), pipeline stages, tags, the never-contact list, messaging (country code and message templates), voice note language, data backup/restore, and reset utilities. In the business app it also holds **Workspace** (name, tenant ID), **Team** (members, roles, invitations), and **Your account**. |
| **Administration** | `/admin` | Super admins only (business app): create company workspaces with their tenant ID, invite each one's first owner, rename, suspend, and reactivate. |

Global actions available everywhere: **Compose** (WhatsApp, Email, or Copy), **Call** (phone or WhatsApp), **Plan next step**, and **Voice note** (`V`, or the floating mic button on phones).

---

## 🏗️ Technical Architecture

### Tech Stack
- **Frontend Core:** HTML5 + Vanilla CSS3 + Modern ES6+ JavaScript modules.
- **Styling:** Bespoke design system in `css/` using CSS Custom Properties (Design Tokens), glassmorphism (`backdrop-filter`), CSS Grid/Flexbox layouts, and hardware-accelerated animations.
- **Charts:** Native HTML5 `<canvas>` rendering (`js/charts.js`, `js/chart-render.js`) — zero third-party chart libraries.
- **Backend (business app only):** [Cloudflare Pages Functions](https://developers.cloudflare.com/pages/functions/) in `functions/` and `server/`, with a [D1](https://developers.cloudflare.com/d1/) (SQLite) database. It has no npm runtime dependencies: Google sign-in, cookie signing, and ID-token verification use the platform's WebCrypto. The server imports the same `js/validation.js`, `js/migrate.js`, and `js/settings.js` as the browser, so data is checked by exactly the same rules on both sides.
- **Testing:** [Vitest](https://vitest.dev/) (dev-only). Unit, integration and contract tests run in `jsdom`, and API tests run inside the real Workers runtime with a local D1 via `@cloudflare/vitest-pool-workers`.
- **Voice:** The browser's built-in Web Speech API (`SpeechRecognition`). There is no extra service or API key. Where it isn't available (for example Firefox), the voice sheet becomes a typed quick note, so you can still use the phone keyboard's dictation key.
- **Hosting & CDN:** [Cloudflare Pages](https://pages.cloudflare.com/) delivering global edge static distribution, HTTP/3, and automatic TLS.
- **Configuration & Secrets:** [Infisical](https://infisical.com/) centralized secret and variable management.

### Project Structure
```text
nexus_crm/
├── index.html               # The app shell; <meta name="nexus-mode"> says demo or business build
├── css/                     # Design tokens, base, components, features, outreach, cloud (sign-in, admin), responsive, animations
├── js/                      # The client, no framework: views (Briefing, Pipeline, Roster, Chronicle, Radar, Customers,
│                            #   Outreach, Settings), store and migrations, sync and boot for the business app, campaigns,
│                            #   replies, priority engine, mail checks (mail-lint.js), staging allow-list (send-to.js)
├── functions/               # Cloudflare Pages Functions: thin routes for /api/* and /auth/* into server/
├── server/                  # The business app's server: auth and sessions, tenants and roles, records and sync,
│   └── mail/                #   leads and lead search, working set; mail/ = Gmail, schedule, sending run, replies, triage
├── jobs/                    # The sending job Worker (worker.js, wrangler.toml): every five minutes, reads replies, sends what is due
├── migrations/              # D1 schema: 0001 records and tenants, 0002-0005 leads and campaigns, 0006-0009 mail
├── scripts/                 # Build stamp, deploy checks (check-*-config, smoke.sh, deploy-preflight.sh, check-jobs-deploy),
│                            #   push-*-secrets.sh (Infisical to Cloudflare), staging tools, Excel template, lead import
├── docs/                    # User, Email Sending and Operator guides, the rep guide (rep-guide.html), screenshots, design notes
├── tests/
│   ├── contract/            # Design system and constraint tests
│   ├── integration/         # Views and user workflows (jsdom)
│   ├── unit/                # Logic, store, sync, campaigns, mail checks, deploy scripts
│   └── worker/              # API and job tests in the Workers runtime with a local D1
├── .github/workflows/       # test.yml (tests on every PR and push to main), deploy.yml (staging on merge, production on Run workflow)
├── package.json             # npm scripts and dev dependencies
├── vitest.config.js         # Vitest configuration (jsdom)
├── vitest.workers.config.js # Vitest configuration (Workers runtime)
└── wrangler.toml            # Business app: Pages project, D1 binding, production vars, [env.preview] = staging
```

---

## 💾 Data Storage & Isolation

The application employs an isolated, reactive client-side store backed by browser `localStorage`:
- **Collections:** `companies`, `contacts`, `deals`, `activities`, `customers`, `orders`, `tags`, `lists`, `segments` (saved views), `campaigns` and `settings`.
- **Validation:** Every read/import validates schema integrity against `js/validation.js`.
- **Migrations:** Older data is upgraded automatically when it's loaded or imported. The version 1 to version 2 upgrade builds company records from contacts' company names, turns each deal's contact into its primary stakeholder, and marks existing activities as done. Before stored data is migrated, the untouched original is kept under `<storageKey>:backup:v<old version>`. That copy is never overwritten, so nothing is lost if you need to roll back.
- **Portability:** Built-in JSON export and import in the **Settings** view allows complete data portability with zero lock-in.
- **Excel:** **Settings ➔ Data Management ➔ Excel** downloads a blank template or the current records as `.xlsx`, and imports an edited workbook. The import is previewed, then merged: a row with an ID updates that record, a row without one matches by email, name, or title, or else is added, and nothing is deleted. The workbook is written and read in the browser (`js/xlsx.js`, `js/spreadsheet.js`) with no libraries. In the business app, changes are sent in batches of 200 through `/api/changes`. See the [User Guide](docs/USER_GUIDE.md#55-adding-and-updating-records-in-bulk-with-excel) for the column reference and the bulk-load steps. `npm run template` regenerates [`docs/templates/nexus-import-template.xlsx`](docs/templates/nexus-import-template.xlsx) and the filled-in [`nexus-sample-data.xlsx`](docs/templates/nexus-sample-data.xlsx).

### Demo vs. Business App
1. **Demo Site (`demo.nexus.snilld.in`):**
   - Automatically bootstrapped with rich sample data on initial visit (`seed: true`).
   - Storage Key: `nexus_data`. Nothing leaves the browser and there is no sign-in.
2. **Business App (`nexus.snilld.in`):**
   - Chosen by the build, not the address: `npm run build:scrm` marks the page `<meta name="nexus-mode" content="business">`, and the demo build keeps `demo`. So the business app works on any address (`nexus.snilld.in`, `staging.nexus.snilld.in`, `localhost:8788`). `?mode=cloud` still switches one browser to the business app on a demo copy, and `?mode=local` switches it back.
   - The server (D1) is the source of truth. Each browser keeps a cache per workspace under `nexus:t:<tenant_id>`, plus an outbox of changes not yet sent (`nexus:t:<tenant_id>:outbox`).
   - Before this app was multi-tenant, scrm kept everything in this browser under `nexus_scrm_data`. That key is now only read once, to offer importing it into the owner's workspace (see [Migrating the Original scrm Data](#-migrating-the-original-scrm-data)).
   - `?empty=1` on the local dev server still opens a clean, browser-only copy for quick testing.

---

## 🏢 Multi-Tenant Workspaces & Google Sign-In

![Google sign-in](docs/screenshots/cloud-signin.png)

### Tenants
A **tenant** is one company's private workspace: its contacts, companies, deals, Chronicle, customers, orders, tags, and settings. Each tenant has a permanent `tenant_id` such as `tnt_snilld`. Every row in the database carries the tenant ID, and the server always takes it from the signed-in session, never from the request. Tenants can't see or change each other's data, and the API tests check this explicitly.

### Who can do what
| Role | Can |
|---|---|
| **Member** | Work with all contacts, deals, the Chronicle, and customers. Export a backup or an Excel file. |
| **Admin** | Everything a member can, plus rename the workspace, invite or remove members and admins, and import records from Excel. |
| **Owner** | Everything, including inviting owners, changing anyone's role, importing a backup, and clearing all data. A workspace always keeps at least one owner. |
| **Super admin** | Platform operators, listed in `SUPER_ADMIN_EMAILS`. They use the [Administration console](#administration-console) at `/admin` to create tenants and invite their first owner. Being a super admin doesn't give access to any tenant's data. |

### Signing in
- **Google only, invite-only.** People sign in with Google. If the verified email of their Google account (Gmail or a Google Workspace address on your own domain) has an invitation, they join that workspace on first sign-in. If it doesn't, they see "You're not in a workspace yet".
- **Security:** standard Google authorization code flow with PKCE, a one-time state and nonce, and full ID-token checks (signature against Google's keys, audience, issuer, expiry, verified email). The session is an `HttpOnly`, `Secure`, `SameSite=Lax` cookie that lasts 30 days. The database stores only a hash of it. Every change request must come from the app's own origin and carry an `X-Nexus` header, which blocks cross-site requests.
- **Several workspaces:** someone invited to more than one company picks one after sign-in and can switch later from the account menu.

### Offline and sync
- The app opens from the local cache instantly, then pulls changes from the server. It pulls again when the tab regains focus, when you come back online, and every 60 seconds.
- Your edits apply locally right away and are sent in small batches shortly after. Offline, they wait in the outbox (which survives a reload) and a banner says so. They are sent when you reconnect.
- **Large workspaces sync a working set.** Once a workspace has more than 5,000 contacts (and its lead index is complete), each browser receives every deal, activity, customer and campaign, but only the contacts and companies the team is working: anyone contacted, in a campaign, on a deal or customer, or past the "new" stage. Untouched leads stay on the server and are searched, filtered, bulk-edited and imported there (**Outreach**). Opening a lead from the Leads table fetches it on demand. The rule lives in `server/working-set.js`; the threshold can be changed with the `WORKING_SET_MIN` variable.
- If two people edit the same record, the last save wins. Changes the server rejects (for example a contact with no name) are reported in a toast.

### Administration console
![Administration console](docs/screenshots/cloud-admin.png)

At `/admin`, a super admin creates a tenant (company name, optional tenant ID, and the email of the owner's Google account), sees each tenant's members, records, and pending invitations, and can invite another owner, rename, suspend, or reactivate. Suspended workspaces are hidden from their members until they're reactivated. Nothing is deleted.

---

## 🚀 Deployment & Environments

NEXUS CRM is deployed on Cloudflare Pages as three projects in two accounts: the demo (`nexus-crm`) and the business app (`nexus-scrm`) in the `snilld` account, and staging (`nexus-scrm-staging`) in the account named `staging`. Production and staging each have their own database and their own sending job:

| Environment | Purpose | URL | Cloudflare Project | Database | Sending job |
|---|---|---|---|---|---|
| **Demo Instance** | Showcase (seeded, static only) | [https://demo.nexus.snilld.in](https://demo.nexus.snilld.in) | `nexus-crm` | none (browser only) | none |
| **Business App** | Multi-tenant production (Google sign-in, D1) | [https://nexus.snilld.in](https://nexus.snilld.in) | `nexus-scrm` (branch `main`) | `nexus-scrm` | `nexus-jobs` |
| **Staging** | Try changes and migrations before production. Test data; email goes only to our own test addresses | [https://staging.nexus.snilld.in](https://staging.nexus.snilld.in) | `nexus-scrm-staging` (branch `staging`), in the staging account | `nexus-scrm-staging` | `nexus-jobs-staging` |

`https://nexus-scrm.pages.dev` is the same production deployment as `nexus.snilld.in`, on the same database. It is not a staging copy. The earlier addresses `scrm.snilld.in` (business app) and `crm.snilld.in` (demo) still serve the same sites until they are retired (see [Changing an address](#changing-an-address)).

**Two Cloudflare accounts.** Production (and the demo) are in the `snilld` account. Staging is in its own account, named `staging` in the dashboard (id `d3b8b7d744513171ea57b5b424391de9`; it was called `agent-office-staging` before), which it shares with the-office's staging. A staging token or a staging command run against the wrong account cannot reach production's database, project or job.

**Working rule: staging first, then production.** The normal path is GitHub Actions (`.github/workflows/deploy.yml`):

1. **Merge to main.** When the Tests pass, the change is deployed to staging (site, migrations and sending job) and checked there automatically. Migration files merged to main reach the staging database this way, so get them right before merging.
2. **Test on staging** at https://staging.nexus.snilld.in.
3. **Release to production.** Press **Run workflow** on Actions ➔ Deploy. It deploys and checks staging again with the same commit, waits for the owner to approve, records the database's restore point, then migrates and deploys production and checks it.

The [Operator Guide, section 6](docs/OPERATOR_GUIDE.md#6-deploying) has the details, how to restore, and the one-time setup the owner does (two Cloudflare tokens and two GitHub environments). The local commands under [Deployments](#4-deployments) still work and are the fallback.

**Secrets are not deployed by the workflow.** Copy them from Infisical with `npm run staging:push-secrets` or `npm run production:push-secrets`, then redeploy so the site and the job pick them up.

### Cloudflare DNS Configuration
All three addresses are in the `snilld.in` zone, in the `snilld` account:
- `nexus` ➔ CNAME ➔ `nexus-scrm.pages.dev` (Proxied). Custom domain of the Pages project `nexus-scrm`.
- `demo.nexus` ➔ CNAME ➔ `nexus-crm-4yg.pages.dev` (Proxied). Custom domain of `nexus-crm`.
- `staging.nexus` ➔ CNAME ➔ **`staging.nexus-scrm-staging.pages.dev`** (Proxied). Custom domain of `nexus-scrm-staging`, which is in the staging account. The target is the `staging` branch's address on purpose: staging is that branch, and the project's main address (`nexus-scrm-staging.pages.dev`, which Cloudflare suggests) serves nothing.
- `scrm` and `crm`: the earlier addresses, until they are retired.

Pages creates the record itself for a domain in the same account (`nexus`, `demo.nexus`). For `staging.nexus` you add the custom domain in the staging account, then the record here by hand.

### Changing an address
The site builds its Google sign-in links and cookies from the address it is opened on, and the build (not the address) decides business app or demo, so an address can change without a code change:
1. Add the new custom domain to the Pages project (and the DNS record, as above).
2. Add `https://<new address>/auth/callback` and `https://<new address>/auth/mail/callback` to the Google OAuth client's redirect URIs.
3. Change the address in `.github/workflows/deploy.yml` (environment `url` and smoke check) and in the guides.
4. People sign in once more on the new address: the sign-in cookie belongs to the address.
5. **Retire the old address last, with a redirect rule** (Rules ➔ Redirect Rules in the zone, 301 to the new address). Before that, have everyone open the old address once while online, so changes their browser still holds are sent. Browser storage belongs to the address: after the redirect, the old address's browser copy can no longer be opened. On `scrm.snilld.in` this includes any data from before sign-in that was never imported (see [Migrating the Original scrm Data](#-migrating-the-original-scrm-data)).
6. Then remove the old redirect URIs from the OAuth client.

### Google sign-in and mailboxes (one OAuth client)
NEXUS uses **one Google OAuth client** (Google Cloud project `nexus-crm`, APIs & Services ➔ Credentials, type Web application) for both signing in and connecting mailboxes. The code also accepts a separate client for mailboxes (`GMAIL_CLIENT_ID` falls back to `GOOGLE_CLIENT_ID` in `server/mail/gmail.js`), but none is used today.
- **Scopes.** Sign-in asks for `openid email profile` (`server/auth.js`). Connecting a mailbox also asks for `gmail.send` and `gmail.readonly` (`GMAIL_SCOPES` in `server/mail/gmail.js`), and NEXUS refuses the mailbox if they are not granted. Enable the Gmail API in the project and add those scopes to the consent screen.
- **Who can sign in.** If the consent screen's user type is Internal, only accounts in that Google Workspace organisation can sign in or connect a mailbox. Invitations to addresses outside it (for example a Gmail address) need the user type External.
- **Authorized redirect URIs**, two per address:
  - `https://nexus.snilld.in/auth/callback` and `https://nexus.snilld.in/auth/mail/callback`
  - `https://staging.nexus.snilld.in/auth/callback` and `https://staging.nexus.snilld.in/auth/mail/callback`
  - `https://scrm.snilld.in/auth/callback` and `https://scrm.snilld.in/auth/mail/callback` (the earlier address, until it is retired)
  - `http://localhost:8788/auth/callback` (local development)
- **Authorized JavaScript origins** are not used (the browser never talks to Google directly); listing the same addresses there is harmless.
- **Secrets.** `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (site only), and `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` (site and job) hold this client's id and secret, so today the two pairs have the same values. The job is only given the `GMAIL_*` pair, and the push scripts refuse to run without it.

### One-time setup for the business app
1. **Create the database** and copy the printed `database_id` into `wrangler.toml`, replacing the zero placeholder:
   ```bash
   npx wrangler d1 create nexus-scrm
   ```
2. **Create the Google OAuth client** (see [Google sign-in and mailboxes](#google-sign-in-and-mailboxes-one-oauth-client) below).
3. **Set the secrets** on the Pages project (or keep them in Infisical and pipe them in):
   ```bash
   npx wrangler pages secret put GOOGLE_CLIENT_ID --project-name nexus-scrm
   npx wrangler pages secret put GOOGLE_CLIENT_SECRET --project-name nexus-scrm
   npx wrangler pages secret put COOKIE_SECRET --project-name nexus-scrm        # a long random string, e.g. `openssl rand -base64 48`
   npx wrangler pages secret put SUPER_ADMIN_EMAILS --project-name nexus-scrm   # comma-separated Google account emails
   ```
   Never set `DEV_LOGIN` in production. It is also ignored on any host other than `localhost`.
4. **Deploy** with `npm run deploy:scrm`. It first runs `npm run check:production` (see [Test mode and going live](#test-mode-and-going-live)), then builds `dist/`, applies any new D1 migrations remotely, and deploys `dist/` with the Functions in `functions/`.

### Staging

Staging is a second copy of the business app in its own Cloudflare account, `staging`: the Pages project `nexus-scrm-staging` deployed to the branch `staging`, bound to its own database `nexus-scrm-staging`, with its own copy of the sending job, `nexus-jobs-staging`. Until 13 Dec 2026 it was the branch `staging` of the production project, in the production account. It moved, with its data, on 13 Dec 2026 (`npm run staging:move-db` copied the database); the old staging was then removed from the production account, apart from its database, kept for a week as a fallback. `npm run check:staging` refuses the old database's id.

- **It only emails our own test addresses.** Both the site and the job set `APP_ENV = "staging"` and `STAGING_SEND_TO = "getnext.website,test.nexus2027@gmail.com"` in their staging blocks. On staging, `MAIL_MODE` is not used: each email is really sent only when its address is on that list (`mailMayGo` in `server/app-env.js`, matching in `js/send-to.js`), and every other email is recorded as a test send, as before. Answers to replies follow the same rule.
  - **What matches.** A listed domain matches every address on it, plus-addresses included (`name+lead0042@getnext.website`), but not its subdomains unless those are listed too. A listed full address matches itself and its plus-addresses. Case does not matter.
  - **What never matches.** An empty or missing list sends nothing. A wildcard (`*`), an empty entry, a bare top-level domain (`com`) and a whole free mail domain (`gmail.com`, `outlook.com`, `yahoo.com` and the like) are ignored at send time, and `npm run check:staging` refuses them before a deploy. A single full address at a free mail service is allowed (`test.nexus2027@gmail.com`): it matches only that address and its plus-addresses, compared exactly, with no Gmail dot or `googlemail.com` aliases. `STAGING_SEND_TO` in a production block is refused by the check, and ignored by production even if it got there.
  - **Unchanged.** Every check at sending time still applies to a real staging send: do not contact, the never-contact list, a paused campaign, workspace or mailbox, the daily cap and the footer. A real send moves the lead on and keeps the Gmail ids, as in production. The job reads a mailbox's replies only once it has really sent something, so test sends never start inbox reads.
  - **The warm-up on staging.** A real send to an allowed address starts that mailbox's warm-up on staging, as a first real send does in production. A recorded test send does not. Staging has its own database, so this never changes a production mailbox.
  - **Who may do what** still treats staging as test mode: the person who approved an email (or an admin) can press **Run now**.
- **It says so on every page.** `/api/me` returns `environment: "staging"` and `stagingSendTo` there. The app shows a banner above everything (for example "Staging: test data. Email is only really sent to getnext.website addresses and test.nexus2027@gmail.com (with its plus-addresses).", built from the list; "Staging: test data, nothing is sent" when the list is empty) and puts "Staging" in the tab title. The Queue marks each waiting email "will really be sent" or "test only, not sent", and the **Recently gone** list says "sent" or "recorded as a test, not sent". Production does not return the fields and shows no banner.
- **Changing the list.** Edit `STAGING_SEND_TO` in **both** `wrangler.toml` (`[env.preview.vars]`) and `jobs/wrangler.toml` (`[env.staging.vars]`), comma-separated, the same in both. Run `npm run check:staging`, then redeploy **both** the site (`npm run deploy:staging`) and the job (`npm run deploy:jobs:staging`): the site decides what the screen says, the job decides what is sent.
- **It cannot reach the production database by mistake.** It is in another Cloudflare account. Within it, `wrangler.toml` binds the database for every non-production branch deploy (Pages calls these "preview" deployments) in `[env.preview]`, and `jobs/wrangler.toml` does the same in `[env.staging]`. `npm run check:staging` (run first by every staging command) refuses to go on if either id is missing or not a D1 id, is the production id or the old staging database's, differs between the two files, or if `APP_ENV` is missing.
- **Every preview deploy reads `[env.preview]`.** Pages has no per-branch settings, so any deploy to a branch other than the project's production branch gets the `[env.preview]` block and the banner. In `nexus-scrm-staging` that is staging. A preview deploy of the production project `nexus-scrm` gets the staging database's id too, but the production account has no database with that id, so it cannot reach staging's data, and never production's.

**Commands**

Wrangler signed in as the owner sees both accounts. Tell it which one: put the staging account's id in front of every staging command (`CLOUDFLARE_ACCOUNT_ID=<staging account id> npm run deploy:staging`), or pick `staging` when it asks. Picking the wrong account fails: the production account has no `nexus-scrm-staging` project and no database with the staging id.
```bash
npm run deploy:staging        # check, build, apply migrations to nexus-scrm-staging only, deploy the "staging" branch of nexus-scrm-staging
npm run deploy:jobs:staging   # check, then deploy nexus-jobs-staging (same five-minute timer, staging database)
npm run db:migrate:staging    # check, then apply migrations to nexus-scrm-staging only
```

**One-time setup (run once by the owner, signed in to Wrangler, every command against the staging account)**
1. **Create the database** in the `staging` account and paste the `database_id` it prints into **both** `wrangler.toml` (`[[env.preview.d1_databases]]`) and `jobs/wrangler.toml` (`[[env.staging.d1_databases]]`), then check and migrate it:
   ```bash
   CLOUDFLARE_ACCOUNT_ID=<staging account id> npx wrangler d1 create nexus-scrm-staging
   npm run check:staging
   CLOUDFLARE_ACCOUNT_ID=<staging account id> npm run db:migrate:staging
   ```
2. **Create the Pages project.** Its address should be `nexus-scrm-staging.pages.dev`. If Cloudflare gives it another one (the name is taken), use that address everywhere this guide and `.github/workflows/deploy.yml` say `nexus-scrm-staging.pages.dev`.
   ```bash
   CLOUDFLARE_ACCOUNT_ID=<staging account id> npx wrangler pages project create nexus-scrm-staging --production-branch main
   ```
3. **Set the secrets from Infisical.** Staging's values live in Infisical's `staging` environment, together with `CLOUDFLARE_ACCOUNT_ID` (the staging account's id). One command copies them to the site (`nexus-scrm-staging`, preview environment, because staging is the branch `staging`) and to the job (`nexus-jobs-staging`):
   ```bash
   npm run staging:push-secrets
   ```
   It runs `scripts/push-staging-secrets.sh` under Infisical's staging environment. It refuses if a name is missing, or if the account is not the one holding the staging database. It passes each value to Wrangler without printing it, and can be run again after a value changes in Infisical. The site gets `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `COOKIE_SECRET`, `SUPER_ADMIN_EMAILS`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` and `MAILBOX_KEY`; the job gets `MAILBOX_KEY`, `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`. If the job does not exist yet, Wrangler creates an empty one to hold them until the first deploy.
4. **Redeploy after a secret changes**, so the site and the job pick it up (step 7).
5. **Use a different `COOKIE_SECRET` and `MAILBOX_KEY` from production** (for example `openssl rand -base64 48` for each). `COOKIE_SECRET` signs the sign-in cookies, so a separate one means a staging session can never be accepted by production. `MAILBOX_KEY` encrypts the mailbox tokens, so a separate one means tokens stored in staging cannot be read with the production key, and a key leaked from staging does not open production's mailboxes.
6. **Give staging its address and add the redirect URIs.** In the staging account, add the custom domain `staging.nexus.snilld.in` to `nexus-scrm-staging`; in the `snilld.in` zone, add the CNAME `staging.nexus` ➔ `staging.nexus-scrm-staging.pages.dev` (see [Cloudflare DNS Configuration](#cloudflare-dns-configuration)). In Google Cloud, on the OAuth client (see [Google sign-in and mailboxes](#google-sign-in-and-mailboxes-one-oauth-client)): `https://staging.nexus.snilld.in/auth/callback` and `https://staging.nexus.snilld.in/auth/mail/callback`.
7. **Deploy:**
   ```bash
   npm run deploy:staging
   npm run deploy:jobs:staging
   ```
8. **Create the first tenant**, unless the old staging data was copied in (below). A super admin (an address in the staging `SUPER_ADMIN_EMAILS`) signs in at `https://staging.nexus.snilld.in/admin` and creates a test company, then imports test data only.

### How staging moved to its own account (done)

On 13 Dec 2026 staging moved from the production account to the `staging` account: the old staging job was deleted, the new database was created and migrated, `npm run staging:move-db` copied the data (dry run first, then `--apply`; it reads only the old staging database and refuses any other), the secrets were copied with `npm run staging:push-secrets` (the same `MAILBOX_KEY`, so the copied mailbox kept working), and the old preview deployments, preview secrets and redirect URIs were removed. The old staging database (`nexus-scrm-staging`, id `2a732d77-…`, in the production account) is kept until about 20 Dec 2026 as a fallback, then deleted by the owner. `scripts/staging-move-db.mjs` stays in the repository for reference; it is not needed again.

---

## ✉️ Sending Campaign Emails from NEXUS

Email steps of a campaign can be sent by NEXUS itself, from each person's own Google Workspace mailbox, instead of opening their email program.

**How it works**
- In the Queue, the person who owns a lead reads and edits the email, then clicks **Approve and schedule**. Nothing is sent without that click.
- The server checks the text (plain text, one link at most, no unfilled `{fields}`, none of the words we never promise), adds the opt-out line and postal address, and gives the email the mailbox's next free time: weekdays, 8am to 1pm Eastern, spread across the window.
- Each mailbox has a daily cap (40 at most). A mailbox starts at 10 a day and grows by 10 every seven days (up to its own cap), counted from its first real send (`mailboxes.first_sent_at`, migration `0009_mail_go_live.sql`). Test sends do not start it, so a mailbox connected weeks before sending went live still starts at 10.
- A scheduled job (`jobs/worker.js`, the `nexus-jobs` Worker) runs every five minutes. It reads replies and bounces first, then sends what is due. Each email is checked again at that moment: do-not-contact, the never-contact list, a paused campaign or a lead that has moved on all cancel it.
- In production an email goes only if sending was already live when it was approved (`mail_messages.approved_live`, migration `0009_mail_go_live.sql`). An email approved in test mode is recorded as a test send at its time, even after `MAIL_MODE` becomes `"live"`, and **Send now** refuses it. Staging ignores this and keeps its allow-list.
- A setup fault stops a run of the job before it claims any email: a `MAILBOX_KEY` that reads none of the saved mailbox tokens, `GMAIL_CLIENT_ID` or `GMAIL_CLIENT_SECRET` missing while sending can really happen, or Google refusing those client settings (`invalid_client`). No mailbox and no email is changed, and the run's log line (`"job": "mail"`) says what is wrong in `stopped`. Only Google refusing a mailbox (`invalid_grant`, or 401 from Gmail) disconnects it. So does Google answering `unauthorized_client`: it accepted the client settings, but that mailbox was connected through a different Google app (for example one NEXUS used before), so the mailbox shows "This mailbox was connected through a different Google app than the one NEXUS uses now. Connect it again." and its waiting emails stay queued until it is connected again. The other mailboxes keep sending. If one token alone cannot be read while others can, that mailbox is paused with "NEXUS could not read the saved Google access for this mailbox. Connect it again."
- A reply stops the lead's campaign and marks the lead as replied. A bounce marks the lead do not contact. A mailbox with repeated bounces pauses itself.
- Admins can pause all sending from the Queue.
- **What we saw on their site.** On email steps the Queue offers one plain sentence per finding in the lead's imported `Site signals` field (`js/findings.js`: overlay widget, PDF forms, unlabelled fields, images without a text description, missing page language). A rep can add one only after ticking that they checked the site today. Approving records the findings still in the text in `mail_messages.findings` (migration `0008_mail_findings.sql`).
- Admins can set an optional **Scanner link** (https only, `{website}` is replaced by the lead's site) in the sending rules; it appears beside **Open their website**.

**One-time setup**
1. Set up the Google OAuth client for mailboxes (see [Google sign-in and mailboxes](#google-sign-in-and-mailboxes-one-oauth-client)).
2. Set these secrets on the Pages project **and** on the jobs Worker (same values on both). In production, `npm run production:push-secrets` copies all three from Infisical's `prod` environment to both:
   - `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`: the OAuth client.
   - `MAILBOX_KEY`: a long random string. It encrypts the mailbox tokens in the database; if it is lost, every mailbox must be connected again.
3. Apply migrations `0006_mail.sql`, `0007_mail_replies.sql`, `0008_mail_findings.sql` and `0009_mail_go_live.sql` (done by `npm run deploy:scrm`).
4. Deploy the job: `npm run deploy:jobs`. Each run is sized to fit the free plan's limit of requests per run (5 sends, a few inbox reads and reply texts).
5. Each person connects their mailbox from the Queue (**Connect a mailbox**), and an admin enters the business postal address there.

**Replies.** Every reply to a campaign email is kept (table `mail_replies`, migration `0007_mail_replies.sql`) and shown on **Outreach → Replies**, oldest first, to the person whose mailbox received it; admins see everyone's.
- The job stores a reply as soon as it sees it and fetches its text (`text/plain`, or the HTML part as text, with the quoted original trimmed) within a budget of 10 per run; the rest follow on later runs, showing the Gmail preview meanwhile.
- `server/mail/triage.js` sorts each reply with plain word rules (no AI): interested, question, not now, not interested, wrong person, asked to stop, other. Anything ambiguous is "other". The rep can change it. A reply sorted as "asked to stop" (by the rules or by the rep) puts the lead on hold at once: nothing more can be approved or sent to them in any campaign. The lead is marked do not contact, and the address added to the never-contact list, only when the rep presses **Never contact again**, which also cancels anything waiting.
- **Send answer** replies at once in the same Gmail conversation from the mailbox that received it. It passes the same word, plain-text and one-link checks, gets no opt-out footer, and is not limited by the sending window or the daily cap. In test mode it is recorded and not sent, and the reply stays open: a test answer does not count as answered, so the real answer can still be sent later. Only a really sent answer closes the reply and locks it.
- **Remind me on** hides a "not now" reply until a date. Routes: `GET /api/mail/replies` (`?status=handled` for history), `PATCH /api/mail/replies/:id`, `POST /api/mail/replies/:id/answer`, `POST /api/mail/replies/:id/opt-out`.
- Replies are only collected while `MAIL_MODE` is `"live"` for the jobs Worker, because in test mode nothing is sent for anyone to reply to. **Send answer** runs in the web app, so it also needs `MAIL_MODE = "live"` on the Pages project, set in the root `wrangler.toml` `[vars]` (the same variable makes the Queue stop showing test mode); without it answers are recorded and not sent.

### Test mode and going live

The job only records what it would have sent unless `MAIL_MODE` is `"live"`. Production sets it in two places, and both must agree: the root `wrangler.toml` `[vars]` (the site: answers to replies, and what the screen says) and `jobs/wrangler.toml` `[vars]` (the job: campaign emails). Both say `"dry-run"` today. `npm run check:production` refuses `deploy:scrm` and `deploy:jobs` when the two differ, when either is missing, or when either is not `"live"` or `"dry-run"`. Leave both in test mode until a send to your own addresses has been checked end to end on staging.

To go live:
1. Apply the migrations, including `0009_mail_go_live.sql`: `npx wrangler d1 migrations apply nexus-scrm --remote` (also done by `npm run deploy:scrm`). Without it nothing approved is ever really sent, and each live run says the migration is missing.
2. Check the job's secrets: the same `MAILBOX_KEY` as the site, and `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`. If one is wrong or missing, each run stops and says so in `stopped` in its log line, and changes nothing.
3. Decide what to do with emails still waiting from test mode. They will not be sent for real: each is recorded as a test send at its time. To send one for real, cancel it in the Queue and approve it again after the switch.
4. Set `MAIL_MODE = "live"` in both files, run `npm run check:production`, then deploy both: `npm run deploy:scrm` and `npm run deploy:jobs`.
5. Expect 10 emails a day per mailbox in the first seven days after each mailbox's first real send, then 20, 30 and 40 (or less if a mailbox has a lower daily cap).

---

## 🧳 Migrating the Original scrm Data

Before multi-tenancy, everything on `scrm.snilld.in` (the business app's earlier address) lived only in the browser that used it, under the `nexus_scrm_data` key. Browser storage can only be read by pages from the same address, so this import works only on `scrm.snilld.in`, not on `nexus.snilld.in`. Keep `scrm.snilld.in` serving the business app (not redirected) until nobody has such data left.

![Importing data saved before sign-in](docs/screenshots/cloud-legacy-import.png)

1. **Back up first.** In the browser that holds the data, open `scrm.snilld.in` ➔ **Settings** ➔ **Export All Data**, *before* deploying the new version. Keep the JSON file somewhere safe.
2. **Deploy** the business app (see [One-time setup](#one-time-setup-for-the-business-app)). Deploying doesn't touch the data in the browser.
3. **Create the tenant.** A super admin signs in, opens `nexus.snilld.in/admin`, and creates the company (for example "Snilld" with tenant ID `tnt_snilld`) with the email of the owner's Google account.
4. **The owner signs in in the same browser, at `scrm.snilld.in`,** as before. NEXUS finds the old data and, because the new workspace is empty, offers **Bring your existing data into Snilld** with a count of what it found. Choosing **Import into workspace** uploads it in one step. The server checks and upgrades it with the same rules as a normal import.
5. **Nothing is deleted.** After the import, the old copy is moved to `nexus_scrm_data:backup:pre-tenant` in that browser, so the prompt doesn't come back. Until then (for example after choosing **Not now**), **Settings ➔ Data Management** shows a tip to import it or download a copy.
6. **Fallback:** if the data is on another computer or browser, the owner opens **Settings** ➔ **Import Data** in the new workspace and picks the file exported in step 1. This uses the same import.
7. **More than one copy?** If several people kept separate data on scrm in their own browsers, only one copy can become the workspace's starting data, because import only works on an empty workspace. Everyone else sees a tip in Settings to download their copy and send it to the owner for review.

---

## 🔐 Secret & Config Management (Infisical)

Deployment configurations and cloud project identifiers are managed centrally through [Infisical](https://infisical.com/) in the `nexus_crm` project (`Snilld AI` organization):

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare Account Identifier
- `CLOUDFLARE_PAGES_PROJECT`: `nexus-crm` (Demo project)
- `CUSTOM_DOMAIN`: `demo.nexus.snilld.in`
- `CLOUDFLARE_PAGES_PROJECT_SCRM`: `nexus-scrm` (Business project)
- `CUSTOM_DOMAIN_SCRM`: `nexus.snilld.in`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `COOKIE_SECRET`, `SUPER_ADMIN_EMAILS`: business app sign-in. They must also be set as Pages secrets on `nexus-scrm` (see [One-time setup](#one-time-setup-for-the-business-app)), because Functions read them at runtime.
- `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` (today the same values as the sign-in client) and `MAILBOX_KEY`: mailbox sending, copied to the site and the job by `npm run production:push-secrets`.

Cloudflare API tokens for the deploy workflow are kept only in the GitHub environments, not in Infisical: if one is lost, roll it in Cloudflare and paste the new value into GitHub.

Local commands can fetch secrets and execute with:
```bash
infisical run --env=prod -- <command>
```

The `staging` environment holds staging's own values (its own `COOKIE_SECRET` and `MAILBOX_KEY`, never production's) and `CLOUDFLARE_ACCOUNT_ID` set to the staging Cloudflare account. `npm run staging:push-secrets` copies them to the staging site and job; see [Staging](#staging).

Holding a value in Infisical does not put it on Cloudflare: `infisical run` only hands values to the command it runs. The site and the job read their secrets from Cloudflare at runtime, so each one has to be set there too.

For the mailbox in production, one command copies `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` and `MAILBOX_KEY` from the `prod` environment to the production site (`nexus-scrm`) and the production job (`nexus-jobs`):

```bash
npm run production:push-secrets
```

It runs `scripts/push-production-secrets.sh` under Infisical's prod environment. It refuses if a name is missing, or if `CLOUDFLARE_ACCOUNT_ID` is not the account holding the production database. Values go to Wrangler without being printed. The site's other secrets (`COOKIE_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SUPER_ADMIN_EMAILS`) are left alone on purpose: a new `COOKIE_SECRET` signs everyone out, and a wrong Google client stops sign-in. If the job does not exist yet, Wrangler creates an empty one to hold the secrets until the first deploy. Redeploy the site and the job afterwards. Once mailboxes are connected in production, changing `MAILBOX_KEY` means each mailbox has to be connected again.

---

## 🛠️ Local Development & Testing

### Prerequisites
- Node.js 20 or later (CI uses 22)
- Python 3 (for local HTTP server) or any static file server

### 1. Run Locally
Because the application uses native JavaScript ES Modules, run via a local HTTP server:
```bash
# Start local dev server (http://localhost:8765)
npm start
```
- Open `http://localhost:8765` to test the **Demo** mode (seeded data).
- Open `http://localhost:8765/?empty=1` to test a clean, browser-only copy (no sample data).

### 2. Run the Business App Locally
This runs the Functions and a local D1 database with Wrangler:
```bash
cp .dev.vars.example .dev.vars   # then fill it in; .dev.vars is git-ignored
npm run dev                      # http://localhost:8788
```
- `npm run dev` serves the business build, so `http://localhost:8788` opens the business app directly. (Serving the unbuilt files, for example with `npm start`, gives the demo; add `?mode=cloud` there to switch that browser.)
- With `DEV_LOGIN=true` in `.dev.vars`, you can sign in without Google at `http://localhost:8788/auth/dev?email=you@gmail.com&name=Your%20Name`. This only works on `localhost`. Put your address in `SUPER_ADMIN_EMAILS` to reach `/admin` and create a tenant.
- With a real Google client in `.dev.vars`, **Continue with Google** works too, through the `http://localhost:8788/auth/callback` redirect URI.

### 3. Run Test Suite
```bash
npm test               # everything: app tests (jsdom), then API tests (Workers runtime)
npm run test:app       # app tests only
npm run test:workers   # API tests only
npm run test:watch     # app tests in watch mode
```

### 4. Deployments
The normal path is the GitHub Actions workflow (merge to main for staging, **Run workflow** for production); see the working rule under [Deployment & Environments](#-deployment--environments) and the [Operator Guide, section 6](docs/OPERATOR_GUIDE.md#6-deploying).

The local commands below are the fallback. They deploy whatever is in your checkout, so run them from an up-to-date `main`. Every build now carries the commit it was built from (`<meta name="nexus-build">` in the page and `/version.json`), and `sh scripts/smoke.sh <address> [short commit]` runs the same checks the workflow runs:
```bash
# Deploy the demo (demo.nexus.snilld.in): static files only, no Functions
npm run deploy

# Deploy the business app (nexus.snilld.in): checks MAIL_MODE, applies D1 migrations, then deploys with Functions
npm run deploy:scrm

# Deploy the production sending job (nexus-jobs): checks MAIL_MODE first
npm run deploy:jobs

# The production check on its own: the site and the job must set the same MAIL_MODE
npm run check:production

# Deploy to staging first (staging.nexus.snilld.in in the staging account, its own database, emails only the STAGING_SEND_TO test addresses)
npm run deploy:staging
npm run deploy:jobs:staging

# Apply database migrations on their own
npm run db:migrate:local
npm run db:migrate:staging
npm run db:migrate:remote

# Deploy to both instances simultaneously
npm run deploy:all

# Deploy the demo (nexus-crm) with Infisical's prod environment loaded (the business app is npm run deploy:scrm)
npm run deploy:prod

# Copy secrets from Infisical to Cloudflare (the deploy workflow does not set secrets)
npm run staging:push-secrets      # staging site and job
npm run production:push-secrets   # production site and job: GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, MAILBOX_KEY
```

---

## 📄 License
Private & Proprietary. All rights reserved.
