# NEXUS CRM — Enterprise Setup & User Operations Guide

> *"From Morning Briefing to Deal Close: The Complete Operating Manual for High-Velocity Sales Teams."*

---

## 🧭 Executive Introduction

Welcome to **NEXUS**. NEXUS is a dark-mode, high-density sales cockpit engineered for founders, sales directors, and account executives who demand speed, immediate clarity, and tactical focus. 

Unlike conventional CRMs bloated with deep menus and slow server round-trips, NEXUS operates as an instant-load command center built directly on modern web standards.

This guide provides everything needed to:
1. **Choose the correct instance** (interactive demo vs. clean company production).
2. **Configure company settings**, currencies, pipeline stages, and tags.
3. **Execute the daily sales workflow** across all 6 core cockpit views.
4. **Master keyboard shortcuts** and power-user interaction patterns.
5. **Establish robust data backup, security, and migration routines**.

---

## 🌐 1. Instance Selection: Demo vs. Production

NEXUS is deployed in two distinct environments to ensure client presentations and real business operations never interfere with each other:

| Environment | Live URL | Primary Purpose | Sign-in | Where data lives |
|---|---|---|---|---|
| **Demo Cockpit** | **[https://crm.snilld.in](https://crm.snilld.in)** | Product walkthroughs, rep onboarding, sandbox testing | None | Only in your browser, pre-seeded with realistic sample data |
| **Business App** | **[https://scrm.snilld.in](https://scrm.snilld.in)** | Your company's real pipeline, shared with your team | Google, invite-only | Your company's private workspace on the server, with a copy on each device for speed and offline use |

```
                              ┌─────────────────────────────┐
                              │    NEXUS CRM ARCHITECTURE   │
                              └──────────────┬──────────────┘
                                             │
                     ┌───────────────────────┴───────────────────────┐
                     ▼                                               ▼
         DEMO: crm.snilld.in                            BUSINESS: scrm.snilld.in
    ┌───────────────────────────┐                   ┌───────────────────────────────┐
    │ • Auto-seeded demo data   │                   │ • Sign in with Google         │
    │ • Ideal for sales demos   │                   │ • One workspace per company   │
    │ • Reset Demo Data enabled │                   │   (tenant), shared by a team  │
    │ • Stays in this browser   │                   │ • Syncs across devices, works │
    └───────────────────────────┘                   │   offline, Reset Demo hidden  │
                                                    └───────────────────────────────┘
```

> [!NOTE]
> **Workspace isolation:** each company's workspace is identified by its tenant ID, and the server only ever returns the workspace you're signed in to. One company's records can never be seen from another company's workspace.

### 1.1 Signing In (Business App)
![Google sign-in](./screenshots/cloud-signin.png)

1. Open **[scrm.snilld.in](https://scrm.snilld.in)** and choose **Continue with Google**.
2. Use the Google account (Gmail, or a Google Workspace address on your company's domain) whose email your workspace invited. On your first sign-in you join that workspace automatically.
3. Not invited yet? You'll see **You're not in a workspace yet**. Ask your workspace owner or admin to invite your address, then choose **Check again**.
4. Invited by more than one company? Pick the workspace to open. You can switch at any time from the account menu.

Your session lasts 30 days on that device. **Sign out** (account menu or Settings) also removes the workspace copy from the device, so do it on shared computers. If you still have changes that haven't synced, NEXUS warns you before signing out.

### 1.2 The Account Menu and Sync
![Account menu](./screenshots/cloud-account.png)

Your avatar sits at the bottom of the sidebar, with your workspace's name under it. The small dot shows sync status: **green** means all changes are saved, **pulsing purple** means it's syncing, **grey** means offline, and **red** means there's a problem. Click it to see your account and workspace, open **Team & workspace** settings, switch workspace, or sign out.

**Working offline:** NEXUS keeps working without signal. A banner tells you you're offline and how many changes are waiting. They sync automatically when you reconnect, even if you close the tab in between. Your teammates' changes appear when you return to the tab, and otherwise within a minute.

![Offline banner on a phone](./screenshots/m-cloud-offline.png)

### 1.3 Your Team, Roles and Invitations
![Workspace and team settings](./screenshots/cloud-team.png)

In **Settings**, the **Workspace** panel shows the company name and its permanent **Tenant ID** (use the copy button when talking to support). The **Team** panel lists everyone in the workspace.

| Role | What they can do |
|---|---|
| **Member** | Work with every contact, deal, Chronicle entry and customer. Export a backup or an Excel file. |
| **Admin** | Also rename the workspace, invite people, change or remove members and admins, and import records from Excel. |
| **Owner** | Everything, including inviting owners, importing a backup, and clearing all data. Every workspace keeps at least one owner. |

**To invite a teammate** (owners and admins): in **Team**, type the email of their Google account, pick a role, and choose **Invite**. No email is sent. Tell them to open the app and sign in with Google using that address. Until they do, they're listed under **Waiting to join**, where you can **Revoke** the invitation. Invitations last 30 days.

**To change a role or remove someone**, use the role picker or the bin icon on their row. Anyone can leave a workspace with the icon on their own row, except the last owner.

### 1.4 Creating Company Workspaces (Super Admins)
![Administration console](./screenshots/cloud-admin.png)

Platform operators open **[scrm.snilld.in/admin](https://scrm.snilld.in/admin)**. To onboard a company, enter the **Company name**, an optional **Tenant ID** (for example `tnt_helios_bank`; it can't be changed later, and one is suggested from the name), and the **Owner's Google account email**, then choose **Create tenant**. The owner can sign in straight away and invite the rest of their team. Each tenant card shows its members, records and pending invitations, and offers **Invite owner**, **Rename**, **Suspend**, and **Reactivate**. Suspending hides the workspace from its members without deleting anything.

---

## ⚙️ 2. Company Onboarding & Initial Setup

Before your sales team logs their first call or moves a deal, spend 5 minutes configuring NEXUS in **Settings** (`#settings` or press `6`):

![Settings & Configuration Panel](./screenshots/settings.png)

### Step 2.1: Personal & Organization Profile
1. Navigate to **Settings** in the left sidebar.
2. Under **Profile & Organization**, enter your **User Name** or Company Name (e.g., `Acme Sales Lead`).
3. This dynamically personalizes your greeting on **The Briefing** dashboard.

In the business app there's nothing to enter here: each person's greeting and message sign-offs use the first name on their own Google account. Currency, stages, tags, and message templates are shared by the whole workspace.

### Step 2.2: Currency Configuration
NEXUS formats deal values, weighted pipelines, and lifetime revenues with clean international formatting:
- Select your operational currency from the dropdown:
  - **₹ (INR)** — Indian Rupee (supports Lakhs `L` and Crores `Cr` shorthand)
  - **$ (USD)** — US Dollar (supports `K` and `M` shorthand)
  - **€ (EUR)** — Euro
  - **£ (GBP)** — British Pound
  - **¥ (JPY / CNY)** — Yen / Yuan
- All existing deals and metrics automatically recalculate display formatting in real-time.

### Step 2.3: Customizing Sales Pipeline Stages
Every business has a distinctive sales motion. NEXUS comes out of the box with 7 standard stages, each carrying an automated probability weighting:

| Stage ID | Default Stage Name | Win Probability | Strategic Purpose |
|---|---|---|---|
| `prospect` | **Prospect** | 10% | Inbound lead or outbound target identified |
| `qualified` | **Qualified** | 25% | BANT qualification confirmed (Budget, Authority, Need, Timeline) |
| `proposal` | **Proposal** | 50% | Formal quotation, scope of work, or pricing sent |
| `negotiation` | **Negotiation** | 75% | Contract terms, legal review, and final discount discussions |
| `closing` | **Closing** | 90% | Verbal commitment secured; awaiting signature |
| `won` | **Won** | 100% | Contract signed; deal converted to active customer |
| `lost` | **Lost** | 0% | Opportunity closed without sale (captures structured reason) |

*To rename any stage to match your internal terminology, simply edit the label field in the Pipeline Stages panel and click Save.*

### Step 2.4: Setting Up Custom Tags & Segmentation
Tags categorize both contacts and deals across industries, sizes, and priorities:
- Enter a tag name (e.g., `Enterprise`, `SMB`, `Hot Lead`, `Renewal`, `Q4 Target`).
- Pick an accent color from the color swatches.
- Click **Add tag**.

### Step 2.5: Messaging & Voice
- **Default country code:** set the code to add to numbers saved without one (for example `91` for India). A number like `98450 12873` then opens WhatsApp as `+91 98450 12873`.
- **Message templates:** edit the ready-made messages (Follow-up, Thanks for your time, Meeting confirmation, Proposal sent, Check-in), add your own, or reset to the defaults. Templates can use these placeholders, which are filled in when you compose:

| Placeholder | Becomes |
|---|---|
| `{firstName}` | The recipient's first name |
| `{company}` | Their company |
| `{deal}` | The deal you're writing about |
| `{nextStep}` / `{nextStepDate}` | The deal's next planned step and when it is |
| `{myName}` | Your name from the profile |

- **Voice note language:** choose the language used to transcribe voice notes (for example English (India)).

---

## 🚀 3. Daily Sales Playbook: View-by-View Walkthrough

---

### View 1: The Briefing (`#briefing` / Hotkey: `1`)

Your day begins at **The Briefing**. Inspired by morning military and financial market briefings, this dashboard aggregates everything needing your attention before your morning coffee cools.

![The Briefing Dashboard](./screenshots/briefing.png)

#### Core Widgets & UX Elements:
1. **Time-Aware Greeting & Date:** Highlights your active sales volume closing during the current week.
2. **Top-Level KPI Cards:**
   - **Pipeline Value:** Total active opportunity value + deal count and period delta.
   - **Won This Month:** Closed revenue this month + target velocity.
   - **Conversion Rate:** Win-rate efficiency percentage.
3. **Today's Priorities Engine:**
   - Evaluates all active deals and surfaces the top 5 urgent items:
     - 🔴 **Critical:** Deals closing within 7 days.
     - 🟡 **Attention:** Contacts with no touchpoints in 5+ days.
     - ⚡ **High Value:** Top 20% highest revenue opportunities.
     - ⚠️ **At Risk:** Deals stalled in the same stage for 14+ days.
     - 🚩 **Overdue step / No next step:** Deals whose planned step has slipped past its date, or that have nothing planned at all.
   - Each priority has **Message** and **Call** buttons so you can act on it right away.
4. **Up Next:** Your planned steps grouped as Overdue, Later today, and Next 7 days. Tick one off with **Mark done** or open the full agenda in the Chronicle.
5. **Revenue Forecast Chart:** High-definition Canvas area visualization plotting projected revenue alongside weighted confidence intervals.
6. **Live Activity Stream:** Chronological ticker of the latest emails, calls, and status updates across the company.

---

### View 2: The Pipeline (`#pipeline` / Hotkey: `2`)

**The Pipeline** is your tactical Kanban board for driving opportunities across the finish line.

![The Pipeline Kanban Board](./screenshots/pipeline.png)

#### How to Manage Opportunities:
- **Creating a Deal:** Click the primary `+ Deal` button in the top bar. Enter the deal title, customer/prospect name, deal value, stage, priority (`low`, `medium`, `high`, `urgent`), and closing target.
- **Progressing Deals Forward:** Click the forward arrow (`➔`) on any card to advance the deal to the next stage.
- **Accidental Move Safeguards:** Moving a deal backwards prompts a confirmation dialogue to prevent accidental status changes.
- **Marking Deals as Won:** Moving a deal to `Won` triggers an animated celebratory confetti particle burst and prompts to automatically add the account to **Customer HQ**.
- **Capturing Lost Reasons:** Moving a deal to `Lost` prompts for a structured loss category (`Price`, `Competitor`, `Timeline`, `Feature Gap`, or `Ghosted`), feeding into your win/loss analytics.
- **Filtering:** Use the top filter bar to instantly filter by title, company, any stakeholder's name, minimum/maximum value thresholds, or priority pills.
- **Next step on every card:** Each card shows the deal's next planned step and when it's due, or a **Plan next step** prompt when nothing is planned. Overdue steps turn amber.

#### Working with Several People on a Deal
Most deals involve more than one person. Open a deal to see its **People** panel:

![Deal stakeholders](./screenshots/deal-drawer-people.png)

- **Add a stakeholder:** pick someone from the list, optionally choose a role (Decision maker, Champion, Influencer, Finance, Technical, User, Blocker), and click **Add**. People from the deal's company are listed first.
- **Primary contact:** the person marked **Primary** is the default for messages and calls. Click the star on anyone else to make them primary.
- **Remove:** the cross removes a stakeholder from the deal (their contact record stays). An **Undo** button appears in the confirmation toast.
- Each person has their own **Call** and **WhatsApp** buttons, and the card shows their faces as an avatar stack.

#### Clean Business Instance (First Run):
On `scrm.snilld.in`, your pipeline starts clean and ready for your first entry:

![Clean Initial Pipeline](./screenshots/clean-pipeline.png)

---

### View 3: The Roster (`#roster` / Hotkey: `3`)

**The Roster** is your relationship intelligence directory.

![The Roster Contacts View](./screenshots/roster.png)

#### Key Capabilities:
- **Relationship Health Meter (0–100%):** NEXUS calculates a composite health score for each contact based on:
  - Recency of last logged activity.
  - Number of interactions in the last 30 days.
  - Value of associated deals won.
- **Status Filtering:** Quickly toggle between `All`, `Prospects`, `Customers`, and `Inactive`.
- **Contact Card Actions:** Click any contact card to open their contact dossier, review associated deals, view their activity history, or message, call, and plan a next step directly.

#### Companies
Switch the Roster from **People** to **Companies** to see each organisation as one record:

![Companies directory](./screenshots/companies.png)

- Each company card shows its people, open pipeline value, and last touch.
- Open a company to see everyone who works there, its deals, its next steps, and the full shared history.
- **Adding people:** when you type a company name in a contact form, NEXUS suggests existing companies so colleagues are grouped together. A new name creates the company for you.
- **Renaming** a company updates every person who works there. **Deleting** a company keeps the people, deals, and history; they are simply no longer grouped under it.

---

### View 4: The Chronicle (`#chronicle` / Hotkey: `4`)

**The Chronicle** provides a chronological record of every touchpoint between your company and your prospects.

![The Chronicle Activity Feed](./screenshots/chronicle.png)

#### Logging Interactions in Seconds:
At the top of The Chronicle sits the **Quick-Log Action Bar**:
- 📞 **Log Call:** Records call outcome (`Connected`, `Voicemail`, `No Answer`), duration, and key notes.
- ✉️ **Log Email:** Records email subject, summary, and response status.
- 🤝 **Log Meeting:** Captures agenda, attendees, and agreed next steps.
- 📝 **Add Note:** Fast internal briefing notes and deal observations.

#### Interactive Timeline:
- Visual color-coded left borders identify interaction types at a glance:
  - 🔵 Blue = Phone Calls
  - 🟢 Green = Emails and WhatsApp messages
  - 🟣 Purple = Meetings
  - ⚪ Slate = Notes & System Status Changes
- Click any contact badge or deal tag inside a timeline card to immediately jump to that entity.

#### Planning Next Steps: Today, What's Coming, and What's Done
The Chronicle is also your agenda. It always opens on **Today**:

![Upcoming steps above Today](./screenshots/chronicle-upcoming.png)

- **Scroll up** for what's coming: planned steps from the furthest date at the top down to the next one just above Today. Overdue steps sit right under the Today marker so they can't be missed.
- **Scroll down** for the past, newest first, just as before.
- A **Today** button appears whenever you've scrolled away, pointing in the direction of Today.
- Use the **All / Upcoming / Done** filter to see only your agenda or only your history.

**To plan a step**, click **Plan next step** here, on a deal card, a contact, a company, or Customer HQ:

![Plan a next step](./screenshots/plan.png)

1. Give it a title, or tap a suggestion such as *Present GTM deck* or *Follow up*.
2. Choose the type (meeting, call, WhatsApp, email, task) and when: *Later today*, *Tomorrow*, *In 3 days*, *Next week*, or a specific date and time.
3. Pick the person and the deal it relates to, add any notes, and save.

**When a step is due**, its card offers:
- **Mark done:** record the outcome and duration. *Plan the next step* is ticked by default, so the next move gets scheduled straight away and the deal never goes quiet.
- **+1 day / +1 week:** reschedule in one click (with **Undo**). Overdue steps move relative to today, keeping their time.
- **Edit** or **Delete** for anything else.

---

### View 5: The Radar (`#radar` / Hotkey: `5`)

**The Radar** is your executive sales analytics cockpit. Powered by native Canvas 2D rendering, it provides instantaneous visual intelligence without external analytics cookies or third-party trackers.

![The Radar Analytics Cockpit](./screenshots/radar.png)

#### Four Diagnostic Quadrants:
1. **Sales Conversion Funnel (Top-Left):** Visualizes drop-off rates across stages to pinpoint bottlenecks in your sales cycle.
2. **Revenue Heatmap (Top-Right):** A GitHub-style daily calendar activity matrix showing revenue velocity and active dates.
3. **Stage Velocity Breakdown (Bottom-Left):** Measures the average number of days deals spend in each pipeline stage.
4. **Win / Loss Ratio (Bottom-Right):** Visual donut chart displaying the win percentage alongside loss reason categorization.

*Use the top-right date range selector to toggle between `This Month`, `This Quarter`, `Year to Date`, or `All Time`.*

---

### View 6: Customer HQ (`#customers` / Hotkey: `6`)

Once a deal is marked **Won**, the account transitions to **Customer HQ** for post-sale account management and recurring revenue tracking.

![Customer HQ Account Center](./screenshots/customers.png)

#### Account Capabilities:
- **Account Ledger:** Left panel list sorted by lifetime revenue and account activity.
- **Financial Statistics:** Real-time summary cards for Total Revenue, Total Orders, Average Order Value (AOV), and Last Purchase Date.
- **Order Management:** Click **+ New Order** to record new invoices, renewals, or expansion purchases.
- **Account Notes & Upsell Deals:** Maintain renewal opportunities directly linked to the customer account.
- **People:** Every person at the customer's company is shown, with message, call, and next-step actions for the whole account.

---

### View 7: Outreach (`#outreach` / Hotkey: `7`)

Outreach is for working a large list of prospects: bring the list in, slice it, release it to the team in batches, and work it one lead at a time. It has four tabs.

#### Leads
- **Grid (the default):** one line per lead, so 20 or more fit on a large screen. Lead, Score, Company, Email and Status are always shown; Phone, Title and Website are on until you turn them off. **Columns** adds Type, State, City, Seen on site, Platform, Deadline, Account tier, Email kind, Owner, Campaign step, Next due, Last contact, Touches, Tags and Source (the details that came with an import). The tick box and Lead column stay put while you scroll sideways; long text is cut short, and hovering shows it in full. Click Lead, Score, Company, Next due, Last contact or Touches to sort.
- **Change Status or Owner in the grid:** click the cell, pick from the list, and it is saved. The usual rules apply: you can take a lead yourself, but only an admin can give it to someone else; if the change is not allowed, the message says why and the cell goes back. Do-not-contact leads can't be changed here.
- **Grid or List:** the switch beside the search box goes back to the earlier list (with the tags and last contact under each name). Phones and narrow windows always get the list. Your choice, your columns and whether the filters are open are remembered on this device only.
- **Filters** (behind the **Filters** button in the grid, which shows how many are on) with a live count beside each option: never contacted, has email / phone / LinkedIn, owner, lead status, lists and tags. Click a tag to require it; use the small × beside it to leave those leads out. Filters in use show as chips above the grid either way.
- **Load more** adds the next 100 leads under the ones shown, as far as the list goes.
- **Search** matches the start of any word in the name, company, email or title.
- **Saved views:** once filters are applied, choose **Save this view** and name it. It appears as a chip above the table and can be used as a campaign's audience. The filters also live in the page link, so a view can be bookmarked or shared.
- **Bulk changes:** tick leads (or tick the heading box, then **Select all N that match**) to assign an owner, share leads evenly across the team, add or remove a tag, add to a list or campaign, set the status, or mark do not contact. Changes to more than 25 leads ask for confirmation first.

#### Import
1. Choose a `.csv` or `.xlsx` file with a header row and one lead per row. Any column layout works.
2. Confirm what each column is. NEXUS guesses from the headers; columns it doesn't recognise are kept as extra fields on the lead unless you choose **Do not import**.
3. Optionally apply tags, a list, an owner and a source to every lead in the file.
4. Review the counts (new, updated, repeats merged, skipped) before anything is saved, then import.

People already in the workspace are matched by email, then phone, then name and company. A match only fills in blanks and adds tags and lists; it never overwrites what is recorded. Addresses on the **Never contact** list (Settings) are skipped. Each import is listed under **Recent imports** with **View leads** and **Undo**; undo removes only leads nobody has worked since. In the business app, importing is limited to admins and owners.

#### Campaigns
A campaign is a sequence of touches for a group of leads.
- **Setup:** name, goal, who it is for (all leads, a saved view or a list) and touches per person per day.
- **Sequence:** up to 12 steps, each with a day, a channel (email, call or LinkedIn), a message or call script and an optional note to the team. Messages can use `{firstName}`, `{name}`, `{company}`, `{title}`, `{website}`, `{myName}` and `{field:Column name}` for extra imported fields.
- **Waves:** **Release next wave** adds the next batch of leads, best score first, skipping anyone already in the campaign, marked do not contact, or closed out. The panel shows the touches still owed and roughly how many working days that is.
- **Results:** a funnel from enrolled to meeting booked, touches and positive replies per step, and a per-person table.

A campaign must be **started** before its leads appear in anyone's queue, and can be paused at any time.

#### Queue
The Queue lists the touches due for you today, oldest first, one lead at a time.
- The lead's details, extra fields and earlier touches are on one side; the step and its filled-in message are on the other. Edit the message before sending if you want to personalise it.
- One button opens your email with the subject and body filled in, dials the number, or opens the LinkedIn profile. NEXUS does not send anything itself.
- Then choose what happened. **Sent**, **No answer**, **Left voicemail** and **Spoke, follow up** move the lead to the next step. **Replied**, **Interested**, **Meeting booked**, **Not interested** and **Wrong person or bad details** stop the sequence and set the lead's status. Every outcome is saved to the Chronicle.
- `Alt` + `1`–`9` picks an outcome from the keyboard, in the order shown.
- **Skip until tomorrow**, **Skip a week** and **Do not contact** are below the outcomes.
- After **Interested** or **Meeting booked**, NEXUS offers to create a Pipeline deal for that person.

Leads with no owner appear in everyone's queue, so assign owners before releasing a wave to a team. The Briefing shows a card when you have outreach touches due today.

---

### Reaching Customers: Message, Call, and Voice Notes

These three actions are available across the app: on contacts, companies, deals, Customer HQ, Briefing priorities, and Chronicle steps.

#### Send a WhatsApp Message
![Message composer](./screenshots/composer.png)

1. Click **Message**. The relevant person is already chosen. On a deal with several stakeholders, tap a different person at the top to switch.
2. Tap a template to fill in the message, or write your own. The preview shows how it will look as a WhatsApp bubble.
3. Click **Send on WhatsApp**. WhatsApp opens (the app on a phone, WhatsApp Web on a computer) with that person's chat and your message ready. Tap send there.
4. A copy is saved to the Chronicle as a WhatsApp entry against the person and deal. If you didn't send it after all, use **Undo** in the toast.

**Email** opens your mail app with the same text, and **Copy** copies it for any other channel. If the person has no phone number, NEXUS tells you and offers Email or Copy instead.

#### Call Someone
![Call options](./screenshots/call-options.png)

Click **Call** and choose how:
- **Phone call** rings them from your phone's dialler.
- **WhatsApp call** opens their WhatsApp chat; tap the call icon there to ring.
- **Copy number** or **Log a call you already made** are there too.

On a deal with several people, NEXUS first asks who to call. When you return to NEXUS after the call, it asks **How did the call go?** with the person, channel, and duration already filled in. Just add the outcome and save.

#### Voice Notes on the Go
Between meetings, in the car or at a café, speak your notes instead of typing them:

| Recording | Review & save |
|---|---|
| ![Recording a voice note](./screenshots/m-voice-recording.png) | ![Reviewing a voice note](./screenshots/m-voice-review.png) |

1. On a phone, tap the purple **mic button** at the bottom right. On a computer, press `V`.
2. Allow microphone access the first time. Speak naturally; your words appear as you talk. **Pause** if you're interrupted, then **Done** when finished.
3. Review the text and fix anything the transcription misheard. Pick who it's about (recent contacts are one tap away), link a deal, and optionally tick **Also plan a next step**.
4. **Save note.** It's stored in the Chronicle as a voice note with the time you recorded it.

> [!NOTE]
> Transcription uses your browser's built-in speech recognition (Chrome, Edge, and Safari, including on phones), so audio may be processed by your browser provider, but nothing is sent to NEXUS. In browsers without it, the sheet becomes a **Quick note**: tap the microphone on your phone's keyboard to dictate instead.

## ⌨️ 4. Keyboard Shortcuts & Power-User Controls

NEXUS is designed to be operated with minimal mouse movement. Keep your hands on the keyboard:

| Keybinding | Function | Action Taken |
|---|---|---|
| `1` | Jump to **Briefing** | Opens the morning mission dashboard |
| `2` | Jump to **Pipeline** | Opens the Kanban deal flow board |
| `3` | Jump to **Roster** | Opens the contact directory |
| `4` | Jump to **Chronicle** | Opens the activity timeline |
| `5` | Jump to **Radar** | Opens sales analytics |
| `6` | Jump to **Customer HQ** | Opens customer accounts & orders |
| `N` | **New** | Creates a new record for the current view |
| `/` | **Search** | Focuses the current view's search box |
| `V` | **Voice note** | Starts recording a voice note |
| `?` | **Help / Shortcuts** | Displays on-screen shortcut reference overlay |
| `Escape` | **Dismiss** | Closes any open modal, deal drawer, or popup |

---

## 🛡️ 5. Backup, Security & Data Migration Protocol

Because NEXUS operates on private client-side browser storage without transmitting customer records to external third-party database brokers, following a disciplined backup routine is recommended.

### 5.1 Performing a Weekly Backup (Export)
1. Press `6` or click **Settings**.
2. Scroll to the **Data Management** panel.
3. Click **Export All Data**.
4. NEXUS immediately generates a timestamped JSON file (e.g. `nexus-backup-2026-10-22.json`) containing every contact, deal, activity, order, tag, and pipeline setting.
5. Save this file to your company's secure Google Drive, OneDrive, or local backup repository.

### 5.2 Restoring or Migrating to a New Machine (Import)
1. Open NEXUS on the new laptop or browser.
2. Go to **Settings** ➔ **Data Management**.
3. Click **Import Data** and select your saved JSON backup file.
4. Review the preview summary (e.g. `12 contacts, 8 deals, 24 activities`).
5. Confirm the import. The complete CRM state restores immediately.

In the business app you don't need this to move to a new machine: just sign in there. Importing a JSON file is for restoring a backup. To add or update records in bulk, use Excel instead (see [5.5](#55-adding-and-updating-records-in-bulk-with-excel)). Only owners can do it, and only while the workspace is empty, so a backup is never mixed into live data. To restore over existing data, an owner uses **Clear All Data** first.

### 5.2a Bringing Over Data Saved Before Sign-In
![Importing data saved before sign-in](./screenshots/cloud-legacy-import.png)

If you used `scrm.snilld.in` before sign-in was added, your records were saved only in that browser. When a workspace owner signs in **in that same browser** and the workspace is still empty, NEXUS offers **Bring your existing data into [workspace]** with a count of what it found:
- **Import into workspace** uploads it for the whole team. The old copy stays in the browser as a backup and the offer doesn't appear again.
- **Not now** leaves everything as it is. **Settings ➔ Data Management** keeps a tip with **Import it** and **Download a copy** until you decide.
- If the data is in a different browser, export it there first (before the upgrade, or on the old site) and use **Import Data** in the new workspace.
- Members who also have an old copy see the same tip with **Download a copy**, so they can send the file to the owner.

### 5.3 Automatic Upgrades
When NEXUS adds new capabilities (such as companies and multiple stakeholders per deal), your existing data is upgraded automatically the next time you open the app:
- Contacts with the same company name are grouped into one company record.
- Each deal's contact becomes its primary stakeholder.
- Older backup files are upgraded the same way when imported.

Before upgrading, NEXUS keeps an untouched copy of your previous data in the browser, so nothing is ever lost.

### 5.4 Resetting Demo Data vs. Clearing All Data
- **Reset Demo Data (Available on Demo instance):** Replaces all records with realistic sample data.
- **Clear All Data:** Requires two separate security confirmation prompts. Erases all records and returns the instance to a pristine empty state. In the business app only owners can do this, and it clears the workspace for the whole team.

### 5.5 Adding and Updating Records in Bulk with Excel
![The Excel tools in Data Management](./screenshots/excel-panel.png)

For loading a lot of data at once, or tidying many records together, use the **Excel** tools in **Settings ➔ Data Management**. They work with Microsoft Excel, Apple Numbers, LibreOffice and Google Sheets (**File ➔ Download ➔ Microsoft Excel (.xlsx)**).

- **Blank template** downloads an empty workbook ready to fill in. A copy is also kept in the repository at [`docs/templates/nexus-import-template.xlsx`](./templates/nexus-import-template.xlsx), with a filled-in example at [`docs/templates/nexus-sample-data.xlsx`](./templates/nexus-sample-data.xlsx).
- **Export with records** downloads everything currently in NEXUS (or in your workspace) as a workbook, for example `nexus-snilld-2026-10-25.xlsx`. Edit it and import the same file to make bulk changes.
- **Import from Excel** reads a workbook and shows a preview before anything is saved. In the business app, owners and admins can import. Members can still download both files.

#### How the workbook is laid out
The first sheet, **Instructions**, explains every column. Then there is one sheet per kind of record. Columns marked `*` are required for new rows. Clicking a cell under a header shows a hint, and columns with fixed choices (Status, Stage, Priority, Type, Role) have dropdowns.

| Sheet | One row per | A row without an ID updates the record with the same… |
|---|---|---|
| **Companies** | company | name |
| **Contacts** | person | email, or else name and company |
| **Deals** | opportunity | title and primary contact |
| **Deal people** | person on a deal, with their role | (adds people to the deal) |
| **Activities** | call, email, meeting, note, task or WhatsApp, done or planned | contact, type, title and time |
| **Customers** | won account | contact, or else company |
| **Orders** | order from a customer | customer, description and date |
| **Tags** | tag | name |

You only need the sheets you use. A file with just a **Contacts** sheet is fine.

#### The rules
1. **Rows with an ID update that record.** Rows exported from NEXUS keep their ID in the first column. Keep it, and that exact record is updated even if you change the name or email.
2. **Rows without an ID are new**, unless they match an existing record as listed in the table above. A new contact with the email of an existing one updates that contact instead of creating a duplicate.
3. **Refer to other records by something readable:** a contact by email (or name), a company by name, a deal by title. Companies and tags that don't exist yet are created for you. Contacts, deals and customers must be on their own sheet first.
4. **When you update a record, every column in the sheet is applied, including blank cells.** To leave a field as it is, delete that whole column from the sheet rather than emptying cells.
5. **Nothing is ever deleted.** Records that aren't in the file stay as they are.
6. **Amounts and dates are flexible.** `420000`, `₹4,20,000`, `4.2L`, `1.5Cr` and `50k` all work. Dates can be Excel dates, `2026-12-31`, or day-first `31/12/2026` (with an optional time such as `31/12/2026 14:30`).
7. **Deal people:** listing a deal on this sheet sets everyone on that deal. The primary contact from the Deals sheet always stays on it.

#### Importing
![Import preview with problem rows](./screenshots/excel-preview.png)

After you pick the file, NEXUS shows how many records will be **new**, **updated** and **unchanged** on each sheet. Rows with a problem, such as an invalid email or a deal whose contact can't be found, are listed with their sheet and row number and are skipped. Choose **Import N changes** to save the rest. In the business app the changes go to the server in batches, with a progress bar; keep the tab open until it finishes.

It's safe to import the same file again after fixing the problem rows. Rows that were already imported show as unchanged, so nothing is duplicated.

#### Loading a large amount of data into a workspace (for example `tnt_snilld`)
1. An owner or admin of the workspace signs in and opens **Settings ➔ Data Management**.
2. Choose **Export with records** if the workspace already has data, or **Blank template** if it's empty.
3. Fill in the sheets in this order: **Companies**, **Contacts**, then **Deals**, **Deal people**, **Activities**, **Customers** and **Orders**. Leave the ID column blank for new rows.
4. For very large loads, split the work into files of a few thousand rows each (for example, contacts first, then deals). Each file is previewed on its own, so problems are easier to fix.
5. Choose **Import from Excel**, check the preview, fix any listed rows in the file if needed, and choose **Import N changes**. Teammates see the new records on their next sync.

On the demo site, data stays in this browser, which can hold only about 5 MB (very roughly ten thousand records). If a file is too big, NEXUS says so and imports nothing. Use the business app for large data.

---

## ❓ 6. Frequently Asked Questions (FAQ)

#### Q: How do I invite colleagues or share data?
**A:** Use the business app at **scrm.snilld.in**. An owner or admin invites the email of each colleague's Google account in **Settings ➔ Team** (see [1.3](#13-your-team-roles-and-invitations)). Everyone then works in the same workspace, and changes sync between them automatically.

#### Q: Will clearing my browser cache delete my CRM data?
**A:** In the business app, no: your workspace is stored on the server. Clearing site data only removes this device's copy and signs you out. Any changes made offline that haven't synced yet would be lost, so reconnect first. On the demo, clearing "Cookies and other site data" removes everything, so export a backup first.

#### Q: Can I run this offline?
**A:** Yes! Once the page is loaded, NEXUS works without an internet connection. You can add deals, log calls, and inspect reports while traveling. In the business app your changes sync when you're back online. You need to have signed in on that device at least once.

#### Q: How do I switch the currency symbol?
**A:** Go to **Settings**, locate the **Currency** selector, and choose your preferred symbol (`₹`, `$`, `€`, `£`, `¥`). All cards and statistics update immediately.

---

## 📞 Support & Feedback
For feature requests, bug reports, or customization inquiries, submit an issue to the official repository at:
**https://github.com/appforge3b/nexus_crm**
