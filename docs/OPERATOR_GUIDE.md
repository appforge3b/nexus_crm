# NEXUS CRM: Operator Guide

This guide is for the people who run NEXUS: platform operators (super admins) and workspace owners setting up their company. Team members only need the [User Guide](USER_GUIDE.md). Deployment, secrets and environments are in the [README](../README.md#-deployment--environments); how a release goes out, how to go back and the one-time setup for automatic deploys are in [section 6](#6-deploying).

---

## 1. The Two Sites

NEXUS runs as two separate sites so that demos and real work never mix:

| Site | Address | Purpose | Sign-in | Where data lives |
|---|---|---|---|---|
| **Demo** | [https://demo.nexus.snilld.in](https://demo.nexus.snilld.in) | Walkthroughs, onboarding, practice | None | Only in the visitor's browser, filled with sample data |
| **Business app** | [https://nexus.snilld.in](https://nexus.snilld.in) | Each company's real work, shared by its team | Google, invite only | In the company's workspace on the server, with a copy on each device for speed and offline use |

```
                              ┌─────────────────────────────┐
                              │      NEXUS: TWO SITES       │
                              └──────────────┬──────────────┘
                                             │
                     ┌───────────────────────┴───────────────────────┐
                     ▼                                               ▼
    DEMO: demo.nexus.snilld.in                         BUSINESS: nexus.snilld.in
    ┌───────────────────────────┐                   ┌───────────────────────────────┐
    │ • Sample data on arrival  │                   │ • Sign in with Google         │
    │ • For demos and practice  │                   │ • One workspace per company   │
    │ • Reset Demo Data shown   │                   │   (tenant), shared by a team  │
    │ • Stays in this browser   │                   │ • Syncs across devices, works │
    └───────────────────────────┘                   │   offline, Reset Demo hidden  │
                                                    └───────────────────────────────┘
```

A staging copy of the business app also exists for trying changes before production, in its own Cloudflare account, named `staging` in the dashboard (id `d3b8b7d744513171ea57b5b424391de9`; formerly `agent-office-staging`); see the README. Staging commands (`npm run deploy:staging`, `npm run staging:rewrite-emails` and the like) run against that account: put `CLOUDFLARE_ACCOUNT_ID=<staging account id>` in front of them, or pick `staging` when Wrangler asks.

**Email on staging.** Staging really sends an approved email only when its address is on the staging allow-list, `STAGING_SEND_TO` (today `getnext.website`, where the staging test leads live as `name+leadNNNN@getnext.website`, and `test.nexus2027@gmail.com`). Every other email is recorded as a test send and nothing goes out. Everything else about sending is the same as production: the opt-out footer, the daily cap, do not contact and the never-contact list, pausing, Run now and Cancel. A real send to an allowed address starts that mailbox's warm-up (10 a day in its first week) on staging; recorded test sends do not. Replies to emails that were really sent show up on the Replies tab, and answers to allowed addresses are really sent too.

To change the list, edit `STAGING_SEND_TO` in both `wrangler.toml` (`[env.preview.vars]`) and `jobs/wrangler.toml` (`[env.staging.vars]`), run `npm run check:staging`, and redeploy both the site and the job (`npm run deploy:staging`, then `npm run deploy:jobs:staging`). Only list domains or addresses we own: the check refuses wildcards, bare top-level domains and a whole free mail domain such as gmail.com, and it refuses the setting anywhere in production. A single full address at a free mail service is allowed (today `test.nexus2027@gmail.com`): it gets real email, and so do its plus-addresses (`test.nexus2027+0001@gmail.com`), but nothing else at gmail.com.

**Email in production.** Production stays in test mode until whoever runs NEXUS switches the site and the sending job to live together (README, "Test mode and going live"). Emails approved during test mode are never sent for real afterwards: they are recorded as test sends. Cancel them and approve them again after the switch if they should go. A deploy is refused when the site and the job disagree on test mode or live (`npm run check:production`).

**Use two different mailboxes.** The mailbox that sends (connected in the Queue) must not be the inbox that receives the test leads. If you connect `name@getnext.website` and the leads are `name+lead0001@getnext.website`, the email still arrives, but in the same Google account: NEXUS cannot tell a reply there from its own email, so replies never show up. The Queue warns when a lead's address reaches the sending account. Send from another account (any mailbox you can connect), and read the test leads' inbox at `name@getnext.website`.

### End-to-end test on staging

1. **Connect a mailbox.** On staging, Outreach ➔ Queue ➔ Sending from NEXUS ➔ **Connect a mailbox**, with a sending account that is not the test leads' inbox. The panel says "Staging: approved emails to getnext.website addresses and test.nexus2027@gmail.com (with its plus-addresses) are really sent at their scheduled time. All others are recorded, not sent."
2. **Approve.** Open a test lead (`name+leadNNNN@getnext.website`). Under **Approve and schedule** it says "On staging this one is really sent". Approve it.
3. **Run now.** In **Waiting to go** the email says "will really be sent". Press **Run now**.
4. **See it arrive.** Within about five minutes it is in the `name@getnext.website` inbox, with the opt-out line and postal address underneath. In the Queue, **Recently gone** shows it as "sent", and the lead has moved to its next step.
5. **Reply.** From that inbox, reply to the email (as `name@getnext.website`; that is fine, replies are matched by conversation, not by address).
6. **See it in Replies.** Within about five minutes it is on Outreach ➔ **Replies**, sorted (for example "Interested"), and the lead's campaign has stopped.
7. **Answer it.** Write an answer and press **Send answer**. It arrives in the same conversation in that inbox. An answer to an address not on the list is only recorded, and the reply stays open.
8. **Opt out.** On a second test lead, repeat steps 2 to 5 and reply "Please remove me from your list." It shows on Replies as **Asked to stop**. Before you press anything, check the hold: in the Queue that lead is left out, and approving any email to them (in any campaign) says "This lead has a reply waiting to be sorted". Press **Never contact again** and confirm: the lead is marked do not contact, and both `name@getnext.website` and the lead's own address go on the never-contact list (Settings). A new email to that lead can no longer be approved.
9. **Reconnect.** Disconnect the mailbox, reply once more to the first test email from the test inbox, then connect the same mailbox again. Within about five minutes the new reply is on Replies. A reconnect keeps the mailbox's place in its inbox, so what arrived while it was disconnected is still read.

Emails to anyone not on the list are only recorded at each step ("test only, not sent"; "recorded as a test, not sent"), and NEXUS reads no inbox for them.

**How the job reads replies.** Every run reads the new inbox messages of each mailbox since its bookmark. A message in a conversation NEXUS did not start costs no extra Gmail request. At most 15 messages in NEXUS conversations are read per run across all mailboxes; the rest wait for the next run, and the bookmark never moves past a message that was not read. A message Gmail says is gone is skipped. Any other failure to read one message is retried next run, and the messages after it are still read. When Gmail no longer keeps history back to the bookmark (Gmail keeps it for about a week, sometimes less: a mailbox paused or disconnected that long, or the job down that long), the job catches up once: it lists the inbox from a day before the mailbox was last read (at most 30 days back) and records replies and bounces in the conversations of emails that mailbox sent in those 30 days. A catch-up costs one profile request, at most two list requests and at most 15 reads, and only one mailbox catches up per run. If it hits those limits, the job's log line (`"job":"mail"`, in `errors`) says the catch-up reached its limit; check that mailbox's inbox by hand.

### Pointing every staging lead at the test inbox

When staging holds real-looking leads (an import of a real list, for example), rewrite their emails so every one is a numbered plus-address of the test inbox: `test.nexus2027+0001@gmail.com`, `+0002` and so on. Staging can then really send to all of them, and everything arrives in one inbox you can read. Leads with no email stay blank. The numbers follow the order the leads were created and are unique across the whole staging database.

Run it from your own computer, signed in to Wrangler (`npx wrangler login`):

1. **See what would change** (changes nothing):
   ```
   npm run staging:rewrite-emails -- --to test.nexus2027@gmail.com
   ```
   It prints how many leads would change, five examples (old addresses masked), and how many emails are approved and waiting to send.
2. **Cancel the waiting emails first** if there are any (Queue ➔ Waiting to go ➔ Cancel). They keep the old address; if left, each is cancelled at sending time with "The lead's email address changed after approval" and the lead returns to the Queue.
3. **Make the change:**
   ```
   npm run staging:rewrite-emails -- --to test.nexus2027@gmail.com --apply
   ```
4. **Check:** it ends with "Still to change: 0. Lead index out of step: 0." If not (someone edited a lead while it ran, or a step stopped), run the same command again: it only finishes what is left.
5. **Tell testers to reload** the staging site, or sign out and in. Browsers already open also pick the change up on their next sync.

It refuses to run unless the database is `nexus-scrm-staging` with the staging id from `wrangler.toml` (never production's), and unless the `--to` address is on `STAGING_SEND_TO`. It changes only the leads' records and the lead lists built from them (search, the Leads grid, duplicate checks). Mail history, replies, the never-contact list, users and mailboxes are not touched. Run it again after importing more leads: existing test addresses stay as they are and only the new leads are numbered.

---

## 2. Workspaces and Tenant IDs

Each company's workspace is a **tenant**, identified by a permanent **tenant ID** such as `tnt_helios_bank`. The server only ever returns the workspace a person is signed in to, so one company's records can never be seen from another company's workspace.

Members can see their workspace's ID in **Settings ➔ Workspace**, with a copy button, so they can quote it when asking for help.

---

## 3. Creating Company Workspaces (Super Admins)

Super admins are the Google accounts listed in the server's `SUPER_ADMIN_EMAILS` setting. They open **[nexus.snilld.in/admin](https://nexus.snilld.in/admin)**.

To onboard a company:
1. Enter the **Company name**.
2. Optionally enter a **Tenant ID** (lowercase letters, numbers, `-` or `_`, starting `tnt_`). It can't be changed later. Leave it blank and one is made from the name.
3. Enter the **owner's Google account email**, then choose **Create tenant**.

The owner can sign in straight away and invite the rest of their team. Each tenant card shows its members, records and pending invitations, and offers **Invite owner**, **Rename**, **Suspend** and **Reactivate**. Suspending hides the workspace from its members without deleting anything.

---

## 4. Bringing Over Data Saved Before Sign-In

Before sign-in was added, everything on `scrm.snilld.in` (the business app's earlier address) was saved only in the browser that used it. Browser storage belongs to the address, so this works only on `scrm.snilld.in`. When a workspace owner signs in **in that same browser, at `scrm.snilld.in`,** and the workspace is still empty, NEXUS offers **Bring your existing data into [workspace]** with a count of what it found:
- **Import into workspace** uploads it for the whole team. The old copy stays in the browser as a backup and the offer doesn't appear again.
- **Not now** leaves everything as it is. **Settings ➔ Data Management** keeps a tip with **Import it** and **Download a copy** until the owner decides.
- If the data is in a different browser, export it there first and use **Import Data** in the new workspace.
- Members who also have an old copy see the same tip with **Download a copy**, so they can send the file to the owner.

The full step-by-step plan, including the backup to take first, is in the README under "Migrating the Original scrm Data".

---

## 5. Files in the Repository

- Excel template: [`docs/templates/nexus-import-template.xlsx`](templates/nexus-import-template.xlsx), with a filled-in example at [`docs/templates/nexus-sample-data.xlsx`](templates/nexus-sample-data.xlsx). `npm run template` regenerates both. The app's **Blank template** button downloads the same empty workbook.
- Rep guide for outreach: [`docs/rep-guide.html`](rep-guide.html).

---

## 6. Deploying

The normal path is: **merge to main → test on staging → press Run workflow for production.** The workflow is `.github/workflows/deploy.yml` (Actions ➔ **Deploy**). The local commands in the [README](../README.md#4-deployments) still work and are the fallback.

### What happens

- **Every merge to main.** When the **Tests** run for that push passes, the **Staging** job:
  1. checks that the environment's Cloudflare token and account id are set and accepted (`scripts/deploy-preflight.sh`)
  2. checks the staging config
  3. applies new migrations to `nexus-scrm-staging`
  4. deploys the site to https://staging.nexus.snilld.in (the project `nexus-scrm-staging`, in the `staging` account)
  5. deploys the staging sending job (`nexus-jobs-staging`)
  6. checks both

  **Migration files merged to main reach the staging database automatically**, so a migration has to be right before it is merged. A late run for an older commit is skipped, so staging never goes backwards.
- **Production, by hand.** In GitHub, open Actions ➔ **Deploy** ➔ **Run workflow** (branch `main`) ➔ **Run workflow**. The run:
  1. checks that the Tests passed for the newest commit on main
  2. deploys and checks staging again with that same commit
  3. waits for the reviewer on the `production` environment to press **Approve and deploy**
  4. checks the production environment's Cloudflare token and account id
  5. records the production database's restore point (below)
  6. checks the production config
  7. applies new migrations to `nexus-scrm`
  8. deploys the site to https://nexus.snilld.in
  9. deploys the production sending job (`nexus-jobs`)
  10. checks both
- **What is checked after each deploy** (`scripts/smoke.sh`, read-only, no secrets):
  - the site serves the app, built from this commit: the page carries `<meta name="nexus-build" content="<short commit>">`, and `/version.json` has the same
  - the page is the business app: it carries `<meta name="nexus-mode" content="business">`. Without it the page would run the browser-only demo, with no sign-in. `npm run build:scrm` sets it; the demo build keeps `demo`. The build decides which app a page runs, not the address, so `nexus.snilld.in`, `staging.nexus.snilld.in` and the older `scrm.snilld.in` all run the business app.
  - signed-out `/api/me` and `/api/data` answer 401, which also shows the database is connected
  - a change sent from another site is refused with 403
  - the local-only dev sign-in is off (404)

  The sending job has no public address. `scripts/check-jobs-deploy.mjs` asks Cloudflare for the job's current deployment and checks that its version carries the commit as its tag; the workflow deploys it with `--tag <short commit>`.
- **Nothing about sending changes.** The pipeline deploys what main says: `MAIL_MODE`, the staging allow-list and the Workers' secrets stay as they are.
- **A deploy is never cancelled halfway** (a migration may be running): a second run waits for the first.

### Going back after a bad production deploy

Before it migrates, each production run prints a **restore point** (a D1 Time Travel bookmark) for `nexus-scrm`, in the log of the step "Record the database's restore point" and in the run's summary, together with the command to use it:

```bash
npx wrangler d1 time-travel restore nexus-scrm --bookmark=<bookmark from the run>
```

- **This puts the whole database back to that moment.** Every change made after it is lost: leads, replies and approvals, as well as the migration. Use it only when a migration broke something, and tell the team first.
- To undo only the code, deploy the previous commit instead: run the local commands from a checkout of that commit, or revert on main and run the workflow.
- Time Travel keeps 30 days.
- The database is never exported by the pipeline. This repository is public, so its logs and artifacts can be read by anyone signed in to GitHub.

### One-time setup (the owner)

Until these exist, the workflow stops at its first check ("…is missing the secret(s): …" or "Cloudflare does not accept…") and deploys nothing. (This setup was done on 13 Dec 2026; the steps stay here for a new token or a new environment.)

Staging and production are in two Cloudflare accounts: production in `snilld`, staging in the account named `staging` (shared with the-office's staging). Each token below is limited to its own account.

1. **Two Cloudflare API tokens.** Create them in the Cloudflare dashboard: My Profile ➔ API Tokens ➔ Create Token ➔ Create Custom Token. Make one named `nexus-deploy-staging` and one named `nexus-deploy-production`, each with:
   - **Permissions:**
     - Account ➔ D1 ➔ Edit (migrations and the restore point)
     - Account ➔ Cloudflare Pages ➔ Edit (the site)
     - Account ➔ Workers Scripts ➔ Edit (the sending job and its schedule)
   - **Account Resources:** Include ➔ one account only: `staging` for `nexus-deploy-staging`, `snilld` for `nexus-deploy-production`. No zone resources are needed.
   - Optionally limit the token to GitHub's IP ranges and set an expiry date.

   Cloudflare cannot limit these permissions to one database, one Pages project or one Worker, only to accounts. With staging in its own account, **the staging token cannot reach production at all.** It can reach everything else in `staging`, the-office's staging included, and a token for the-office's staging can reach NEXUS staging. The production token is only usable from the approved production environment.

   If a run reports an authentication error on a step, that step needs a permission not listed here. Add it and say so in this guide.
2. **Two GitHub environments.** In the repository: Settings ➔ Environments ➔ New environment.
   - Create `staging`:
     - Under Deployment branches and tags, choose **Selected branches and tags** and add `main`.
     - Add the environment secrets `CLOUDFLARE_API_TOKEN` (the staging token) and `CLOUDFLARE_ACCOUNT_ID` (the `staging` account's id, `d3b8b7d744513171ea57b5b424391de9`).
   - Create `production`:
     - The same branch rule (`main` only).
     - The same two secret names, with the production token and the id of `snilld`.
     - Under **Required reviewers**, add the owner. Optionally tick "Prevent self-review" if another person merges.
   - Use environment secrets, not repository secrets, so each job only sees its own environment's token.
3. **Check the Pages dashboard once.** `wrangler.toml` now sets the production site's plain variables (`MAIL_MODE`), and for a Pages project the file then wins over the dashboard. Open nexus-scrm ➔ Settings ➔ Variables and Secrets ➔ Production:
   - If a **plain-text** variable was added there by hand, move it into `wrangler.toml` (if it is not secret) or make it a secret before the first deploy.
   - Secrets are not affected.
4. **First run.** Merge something small to main, or press Run workflow, and watch the Staging job end with the smoke checks green.
