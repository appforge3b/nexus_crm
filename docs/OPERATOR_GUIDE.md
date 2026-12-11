# NEXUS CRM: Operator Guide

This guide is for the people who run NEXUS: platform operators (super admins) and workspace owners setting up their company. Team members only need the [User Guide](USER_GUIDE.md). Deployment, secrets and environments are in the [README](../README.md#deployment--environments).

---

## 1. The Two Sites

NEXUS runs as two separate sites so that demos and real work never mix:

| Site | Address | Purpose | Sign-in | Where data lives |
|---|---|---|---|---|
| **Demo** | [https://crm.snilld.in](https://crm.snilld.in) | Walkthroughs, onboarding, practice | None | Only in the visitor's browser, filled with sample data |
| **Business app** | [https://scrm.snilld.in](https://scrm.snilld.in) | Each company's real work, shared by its team | Google, invite only | In the company's workspace on the server, with a copy on each device for speed and offline use |

```
                              ┌─────────────────────────────┐
                              │      NEXUS: TWO SITES       │
                              └──────────────┬──────────────┘
                                             │
                     ┌───────────────────────┴───────────────────────┐
                     ▼                                               ▼
         DEMO: crm.snilld.in                            BUSINESS: scrm.snilld.in
    ┌───────────────────────────┐                   ┌───────────────────────────────┐
    │ • Sample data on arrival  │                   │ • Sign in with Google         │
    │ • For demos and practice  │                   │ • One workspace per company   │
    │ • Reset Demo Data shown   │                   │   (tenant), shared by a team  │
    │ • Stays in this browser   │                   │ • Syncs across devices, works │
    └───────────────────────────┘                   │   offline, Reset Demo hidden  │
                                                    └───────────────────────────────┘
```

A staging copy of the business app also exists for trying changes before production; see the README.

---

## 2. Workspaces and Tenant IDs

Each company's workspace is a **tenant**, identified by a permanent **tenant ID** such as `tnt_helios_bank`. The server only ever returns the workspace a person is signed in to, so one company's records can never be seen from another company's workspace.

Members can see their workspace's ID in **Settings ➔ Workspace**, with a copy button, so they can quote it when asking for help.

---

## 3. Creating Company Workspaces (Super Admins)

Super admins are the Google accounts listed in the server's `SUPER_ADMIN_EMAILS` setting. They open **[scrm.snilld.in/admin](https://scrm.snilld.in/admin)**.

To onboard a company:
1. Enter the **Company name**.
2. Optionally enter a **Tenant ID** (lowercase letters, numbers, `-` or `_`, starting `tnt_`). It can't be changed later. Leave it blank and one is made from the name.
3. Enter the **owner's Google account email**, then choose **Create tenant**.

The owner can sign in straight away and invite the rest of their team. Each tenant card shows its members, records and pending invitations, and offers **Invite owner**, **Rename**, **Suspend** and **Reactivate**. Suspending hides the workspace from its members without deleting anything.

---

## 4. Bringing Over Data Saved Before Sign-In

Before sign-in was added, everything on `scrm.snilld.in` was saved only in the browser that used it. When a workspace owner signs in **in that same browser** and the workspace is still empty, NEXUS offers **Bring your existing data into [workspace]** with a count of what it found:
- **Import into workspace** uploads it for the whole team. The old copy stays in the browser as a backup and the offer doesn't appear again.
- **Not now** leaves everything as it is. **Settings ➔ Data Management** keeps a tip with **Import it** and **Download a copy** until the owner decides.
- If the data is in a different browser, export it there first and use **Import Data** in the new workspace.
- Members who also have an old copy see the same tip with **Download a copy**, so they can send the file to the owner.

The full step-by-step plan, including the backup to take first, is in the README under "Migrating the Original scrm Data".

---

## 5. Files in the Repository

- Excel template: [`docs/templates/nexus-import-template.xlsx`](templates/nexus-import-template.xlsx), with a filled-in example at [`docs/templates/nexus-sample-data.xlsx`](templates/nexus-sample-data.xlsx). `npm run template` regenerates both. The app's **Blank template** button downloads the same empty workbook.
- Rep guide for outreach: [`docs/rep-guide.html`](rep-guide.html).
