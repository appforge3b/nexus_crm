# NEXUS CRM: User Guide

> *From the morning Briefing to a closed deal: how to use NEXUS day to day.*

---

## 🧭 Introduction

Welcome to **NEXUS**, your team's sales app. It keeps your deals, contacts, customers and outreach in one place, and puts what needs attention today at the top.

This guide covers:
1. **Which site to use** and how to sign in.
2. **Settings**: currency symbol, pipeline stage names, tags, message templates.
3. **The daily workflow** across the seven views: Briefing, Pipeline, Roster, Chronicle, Radar, Customers and Outreach.
4. **Keyboard shortcuts.**
5. **Backups and bulk changes with Excel.**

Setting up workspaces, moving data from before sign-in, and how the two sites are built are covered in the [Operator Guide](OPERATOR_GUIDE.md).

---

## 🌐 1. Which Site to Use

| Site | Address | What it is for | Sign-in | Where data lives |
|---|---|---|---|---|
| **Demo** | **[https://demo.nexus.snilld.in](https://demo.nexus.snilld.in)** | Trying NEXUS out and practising | None | Only in your browser, filled with sample data |
| **Business app** | **[https://nexus.snilld.in](https://nexus.snilld.in)** | Your company's real work, shared with your team | Google, invite only | In your company's private workspace on the server, with a copy on each device for speed and offline use |

Use the business app for real work. Your workspace is private to your company: nobody outside it can see its records.

A third site, **https://staging.nexus.snilld.in**, is for testing changes before they reach the business app. It holds test data and says **Staging** at the top of every page. Use it only when you are asked to. If you used NEXUS at its earlier address, `scrm.snilld.in`, use **nexus.snilld.in** from now on and sign in once more there. Before you switch, open `scrm.snilld.in` once while you are online, so any changes still waiting in that browser are sent: each address keeps its own copy in the browser, and the old address will later only redirect to the new one.

### 1.1 Signing In (Business App)
![Google sign-in](./screenshots/cloud-signin.png)

1. Open **[nexus.snilld.in](https://nexus.snilld.in)** and choose **Continue with Google**.
2. Use the Google account whose email address your workspace invited. On your first sign-in you join that workspace automatically.
3. Not invited yet? You'll see **You're not in a workspace yet**. Ask your workspace owner or admin to invite your address, then choose **Check again**.
4. Invited by more than one company? Pick the workspace to open. You can switch at any time from the account menu.

Your session lasts 30 days on that device. **Sign out** (account menu or Settings) also removes the workspace copy from the device, so do it on shared computers. If you still have changes that haven't synced, NEXUS warns you before signing out.

### 1.2 The Account Menu and Sync

Your avatar sits at the bottom of the sidebar, with your workspace's name under it. The small dot shows sync status: **green** means all changes are saved, **pulsing** (pale indigo) means it's syncing, **grey** means offline, and **red** means there's a problem. Click it to see your account and workspace, open **Team & workspace** settings, switch workspace, or sign out.

**Working offline:** NEXUS keeps working without signal. A banner tells you you're offline and how many changes are waiting. They sync automatically when you reconnect, even if you close the tab in between. Your teammates' changes appear when you return to the tab, and otherwise within a minute.

![Offline banner on a phone](./screenshots/m-cloud-offline.png)

### 1.3 Your Team, Roles and Invitations

In **Settings**, the **Workspace** panel shows the company name and its ID. The **Team** panel lists everyone in the workspace.

| Role | What they can do |
|---|---|
| **Member** | Work with every contact, deal, Chronicle entry and customer. Export a backup or an Excel file. |
| **Admin** | Also rename the workspace, invite people, change or remove members and admins, and import records from Excel. |
| **Owner** | Everything, including inviting owners, importing a backup, and clearing all data. Every workspace keeps at least one owner. |

**To invite a teammate** (owners and admins): in **Team**, type the email of their Google account, pick a role, and choose **Invite**. No email is sent. Tell them to open the app and sign in with Google using that address. Until they do, they're listed under **Waiting to join**, where you can **Revoke** the invitation. Invitations last 30 days.

**To change a role or remove someone**, use the role picker or the bin icon on their row. Anyone can leave a workspace with the icon on their own row, except the last owner.

---

## ⚙️ 2. Settings

Open **Settings** from the bottom of the sidebar, or with the gear button at the top right of the Briefing. Settings has no number key.

![Settings](./screenshots/settings.png)

### 2.1 Profile
- **Your name** (demo only) is used in your Briefing greeting and in message sign-offs. In the business app there's nothing to enter: each person's greeting and sign-offs use the name on their own Google account.
- **Currency symbol** is a short text field (up to 4 characters, `₹` by default). Type the symbol you want, for example `$`. Large amounts are always shortened in Indian units, `L` for lakhs and `Cr` for crores, whatever the symbol.

The currency symbol, stages, tags, never-contact list and message templates are shared by the whole workspace.

### 2.2 Pipeline Stages
NEXUS has seven stages. Each one sets a deal's default win probability:

| Stage | Win probability | Typical use |
|---|---|---|
| **Prospect** | 10% | Lead or target identified |
| **Qualified** | 25% | Need, budget and decision maker confirmed |
| **Proposal** | 50% | Quote, scope or pricing sent |
| **Negotiation** | 65% | Terms and final discussions |
| **Closing** | 85% | Verbal yes; waiting for signature |
| **Won** | 100% | Signed; becomes a customer |
| **Lost** | 0% | Closed without a sale (NEXUS asks why) |

To rename a stage, type the new name in the **Pipeline Stages** panel. It is saved as you type; there is no Save button. A blank name is not saved.

### 2.3 Tags
Tags group contacts and deals (for example `Enterprise`, `SMB`, `Hot Lead`):
- Type a name in **New tag name**, pick a colour with the colour box beside it, and click **Add tag**.
- Rename or recolour an existing tag in place, or delete it with the bin icon.

### 2.4 Never Contact
List email addresses or whole domains, one per line, that must never be imported or contacted. Imports skip any lead that matches. **Never contact again** on the Replies tab adds addresses here too.

Entries are never removed by accident. If someone else changed the settings since your copy was loaded (another person, another device, or the Never contact again button), your save keeps every entry already on the list and NEXUS loads the current list for you. To remove an entry, open Settings again so you have the current list, then remove it and save.

### 2.5 Messaging & Voice
- **Default country code:** the code added to numbers saved without one (for example `+91` for India), for WhatsApp and calls. A number like `98XXX XXXXX` then opens WhatsApp as `+91 98XXX XXXXX`.
- **Message templates:** edit the ready-made messages (Follow-up, Thanks for your time, Meeting confirmation, Proposal sent, Check-in), add your own with **Add template**, or go back to the originals with **Restore defaults**. Templates can use these placeholders, which are filled in when you compose:

| Placeholder | Becomes |
|---|---|
| `{firstName}` | The recipient's first name |
| `{company}` | Their company |
| `{deal}` | The deal you're writing about |
| `{nextStep}` / `{nextStepDate}` | The deal's next planned step and when it is |
| `{myName}` | Your name |

- **Voice note language:** the language used to transcribe voice notes (for example English (India)).

Settings also shows the **Data Management** panel (see section 5) and a list of keyboard shortcuts.

---

## 🚀 3. The Daily Workflow, View by View

The sidebar menu lists the seven views in this order. The number in brackets is the key that opens each one.

---

### View 1: The Briefing (`#/briefing`, key `1`)

Your day starts here.

![The Briefing](./screenshots/briefing.png)

1. **Greeting and date**, with a line on how many deals are expected to close in the next seven days and what they're worth. Under it, up to three chips point at the most urgent priorities.
2. **Three figures:**
   - **Pipeline Value:** the total value of open deals and how many there are. Its percentage compares the value of deals created this month with the value of deals created last month.
   - **Won This Month:** the value and number of deals won this month. Its percentage compares that value with last month's.
   - **Conversion Rate:** this month's win rate (deals won out of deals won or lost this month). The change beside it is in percentage points against last month's rate.
3. **Today's Priorities:** the eight open deals that most need attention, ranked by a score. A deal scores higher when:
   - its expected close date is within seven days, or has passed;
   - nobody has been in touch for 7 days or more (14 or more, or never, counts as going cold);
   - it has sat in the same stage for more than 14 days (more than 30 counts as stalled);
   - it is among the most valuable deals (top 5% or top 20% by value);
   - it is in Closing or Negotiation, or is marked Critical or High priority;
   - once your team plans next steps: its next step is overdue, or it has none.
   The coloured dot shows how urgent it is (critical, high, medium, low), and the text gives the main reason. Each row has **Call** and **Message** buttons.
4. **Up Next:** your planned steps grouped as Overdue, Later today, and Next 7 days. Tick one off with **Mark done** or open the full agenda in the Chronicle.
5. **Outreach:** when you have outreach touches due today, a card links to your Queue.
6. **Revenue Forecast:** revenue won by month, with a three-month forecast and a confidence band.
7. **Activity Feed:** the ten most recent logged activities, with **View all** to open the Chronicle.
8. **Pipeline Flow:** the value and number of deals in each open stage.

---

### View 2: The Pipeline (`#/pipeline`, key `2`)

**The Pipeline** is a board with one column per stage.

![The Pipeline](./screenshots/pipeline.png)

#### Working with Deals
- **Creating a deal:** click **New Deal**. Enter the title, the contact (required), anyone else involved at the same company, the value, stage, expected close date, priority (Low, Medium, High or Critical), and optionally a probability (left blank, it follows the stage) and notes.
- **Moving a deal:** drag its card to another column, or open the deal and choose a stage from the **Stage** list in its details. On a phone, the stages are tabs above the board.
- **Moving backward** asks you to confirm first.
- **Won:** moving a deal to Won shows a short celebration and asks whether to move the account to **Customer HQ**, with the deal recorded as its first order.
- **Lost:** moving a deal to Lost asks why. Pick one of Price, Competitor, No Budget, No Decision, Timing or Other, or type your own reason. The reasons feed the Win/Loss chart on the Radar.
- **Filtering:** search by deal title, company or anyone on the deal; set a minimum or maximum value; pick priorities; or limit to deals created between two dates. Lost deals are hidden until you choose **Show lost**.
- **Next step on every card:** each card shows the deal's next planned step and when it's due, or a **Plan next step** prompt when nothing is planned. Overdue steps turn amber.
- A column shows up to 60 cards. Search or filter to find the rest.

#### Working with Several People on a Deal
Open a deal to see its **People** panel:

![Deal stakeholders](./screenshots/deal-drawer-people.png)

- **Add a stakeholder:** pick someone from the list, optionally choose a role (Decision maker, Champion, Influencer, Finance, Technical, User, Blocker), and click **Add**. People from the deal's company are listed first.
- **Primary contact:** the person marked **Primary** is the default for messages and calls. Click the star on anyone else to make them primary.
- **Remove:** the cross removes a stakeholder from the deal (their contact record stays). An **Undo** button appears in the confirmation toast.
- Each person has their own **Call** and **WhatsApp** buttons, and the card shows their faces as an avatar stack.

#### A New, Empty Workspace
In a new business workspace, the pipeline starts empty, ready for your first deal:

![Empty pipeline](./screenshots/clean-pipeline.png)

---

### View 3: The Roster (`#/roster`, key `3`)

**The Roster** is your directory of people and companies.

![The Roster](./screenshots/roster.png)

#### People
- **Relationship Strength (0 to 100%):** each contact card shows a score built from:
  - how recently you last logged an activity with them;
  - how many activities there were in the last 30 days;
  - how many activities there have been in total;
  - whether they have a won deal, and whether they are a customer.
- **Tabs:** `All`, `Prospects`, `Active`, `Customers` and `Inactive`, each with a count.
- **Contact card:** click a card to open the contact, see their deals and history, and message, call or plan a next step.

#### Companies
Switch the Roster from **People** to **Companies** to see each organisation as one record:

![Companies directory](./screenshots/companies.png)

- Each company card shows its people, open pipeline value, and last touch.
- Open a company to see everyone who works there, its deals, its next steps, and the full shared history.
- **Adding people:** when you type a company name in a contact form, NEXUS suggests existing companies so colleagues are grouped together. A new name creates the company for you.
- **Renaming** a company updates every person who works there. **Deleting** a company keeps the people, deals, and history; they are simply no longer grouped under it.

---

### View 4: The Chronicle (`#/chronicle`, key `4`)

**The Chronicle** is the record of every touchpoint with your prospects and customers, and your agenda.

![The Chronicle](./screenshots/chronicle.png)

#### Logging an Interaction
At the top are **Plan Next Step**, **Message** and **Voice Note**, and four log buttons: **Log Call**, **Log Email**, **Log Meeting** and **Add Note**.

All four open the same short form:
- **Contact** (required) and, optionally, the **Deal**.
- **Title** (required) and a **Description**.
- **Date & time.**
- **Duration** in minutes, for calls and meetings.
- **Via** (Phone or WhatsApp), for calls.
- **Outcome:** free text for the result or next step.

#### The Timeline
- A coloured left border shows the type at a glance:
  - Blue = calls
  - Green = emails and WhatsApp messages
  - Purple = meetings
  - Cyan = tasks
  - Slate = notes
- Click a contact or deal on a timeline card to jump to it.
- Filters: type (All, Calls, Emails, Meetings, WhatsApp, Notes, Tasks), **All / Upcoming / Done**, a date range, and a contact.

#### Planning Next Steps: Today, What's Coming, and What's Done
The Chronicle always opens on **Today**:

![Upcoming steps above Today](./screenshots/chronicle-upcoming.png)

- **Scroll up** for what's coming: planned steps from the furthest date at the top down to the next one just above Today. Overdue steps sit right under the Today marker so they can't be missed.
- **Scroll down** for the past, newest first.
- A **Today** button appears whenever you've scrolled away, pointing in the direction of Today.

**To plan a step**, click **Plan next step** here, on a deal card, a contact, a company, or a customer:

![Plan a next step](./screenshots/plan.png)

1. Give it a title, or tap a suggestion such as *Present GTM deck* or *Follow up*.
2. Choose the type (meeting, call, WhatsApp, email, task) and when: *Later today*, *Tomorrow 10 AM*, *In 3 days*, *Next week*, or a specific date and time.
3. Pick the person and the deal it relates to, add any notes, and save.

**When a step is due**, its card offers:
- **Mark done:** record the outcome and duration. *Plan the next step right after* is ticked by default, so the next move gets scheduled straight away.
- **+1 day / +1 week:** reschedule in one click (with **Undo**). Overdue steps move relative to today, keeping their time.
- **Edit** or **Delete** for anything else.

---

### View 5: The Radar (`#/radar`, key `5`)

**The Radar** shows how your pipeline is performing. Its charts are drawn in your browser.

![The Radar](./screenshots/radar.png)

#### Four Charts
1. **Conversion Funnel:** the share of deals that reached each stage.
2. **Revenue Heatmap:** deal value won per day, over the last six months.
3. **Pipeline Velocity:** the average number of days deals spend in each stage.
4. **Win/Loss:** a donut with the win rate, won and lost totals, and a **Why we lose** list of lost reasons.

*Use the range buttons at the top right to choose `This Month`, `Last 3 Months`, `Last 6 Months`, `This Year` or `All Time`, or **Custom** for your own dates.*

---

### View 6: Customers (`#/customers`, key `6`)

The menu item is **Customers**; the page itself is headed **Customer HQ**. When a deal is won and you accept the move, the account appears here for after-sale work.

![Customer HQ](./screenshots/customers.png)

#### What You Can Do
- **Customer list:** on the left, with a search box. Each entry shows lifetime revenue and the number of orders.
- **Figures:** Total Revenue, Total Orders, Average Order Value and Last Order Date.
- **Orders:** click **New Order** to record a sale (description, amount, date, status and notes).
- **Upsell and renewal deals:** start one with **New Deal**; it is linked to this customer.
- **Notes:** saved when you click away.
- **People:** everyone at the customer's company, with message, call and next-step actions.

---

### View 7: Outreach (`#/outreach`, key `7`)

Outreach is for working a large list of prospects: bring the list in, slice it, release it to the team in batches, and work it one lead at a time. It has five tabs: **Leads**, **Queue**, **Replies** (business app only), **Campaigns** and **Import**.

#### Leads
- **Grid (the default):** one line per lead, so 20 or more fit on a large screen. Lead, Score, Company, Email and Status are always shown; Phone, Title and Website are on until you turn them off. **Columns** adds Type, State, City, Seen on site, Platform, Deadline, Account tier, Email kind, Owner (business app only), Campaign step, Next due, Last contact, Touches, Tags and Source (the details that came with an import). The tick box and Lead column stay put while you scroll sideways; long text is cut short, and hovering shows it in full. Click Lead, Score, Company, Next due, Last contact or Touches to sort.
- **Change Status or Owner in the grid:** click the cell, pick from the list, and it is saved. The usual rules apply: you can take a lead yourself, but only an admin can give it to someone else; if the change is not allowed, the message says why and the cell goes back. Do-not-contact leads can't be changed here.
- **Grid or List:** the switch beside the search box goes back to the earlier list (with the tags and last contact under each name). Phones and narrow windows always get the list. Your choice, your columns and whether the filters are open are remembered on this device only.
- **Filters** (behind the **Filters** button in the grid, which shows how many are on) with a live count beside each option: never contacted, has email / phone / LinkedIn, owner, lead status, lists and tags. Click a tag to require it; use the small × beside it to leave those leads out. Filters in use show as chips above the grid either way.
- **Load more** adds the next 100 leads under the ones shown, as far as the list goes.
- **Search** matches the start of any word in the name, company, email or title.
- **Saved views:** once filters are applied, choose **Save this view** and name it. It appears as a chip above the table and can be used as a campaign's audience. The filters also live in the page link, so a view can be bookmarked or shared.
- **Bulk changes:** tick leads (or tick the heading box, then **Select all N that match**) to assign an owner, share leads evenly across the team, add or remove a tag, add to a list or campaign, set the status, or mark do not contact. Changes to more than 25 leads ask for confirmation first.
- **What members can change in bulk (business app):** members can change up to 200 leads at once and can assign leads only to themselves. Admins and owners can change more at once, assign leads to other people (including **Share evenly**), add leads to a campaign in bulk, and take a lead off do not contact. If a change isn't allowed, the message says why.

#### Queue
The Queue lists the touches due for you today, oldest first, one lead at a time.
- The lead's details, extra fields and earlier touches are on one side; the step and its filled-in message are on the other. Edit the message before sending if you want to personalise it.
- **Email steps:** in the business app, once you have connected your mailbox (**Connect a mailbox**), the lead's owner reads the email and clicks **Approve and schedule**. NEXUS sends it from that mailbox at its next free time, weekdays 8am to 1pm Eastern, and adds the mailbox's signature, the opt-out line and the postal address. Each mailbox has its own plain-text signature: press **Add signature** (or **Signature**) on the mailbox line in **Sending from NEXUS**. Write `{signature}` in a campaign email to place it somewhere other than the end. Only the lead's owner can approve. **Open in my mail app** and **Open in Gmail** are always there too: the first opens the email program on your computer, the second opens a new Gmail message in a new tab (in your connected mailbox's Google account, when you have one), both with the subject and text filled in. Without a connected mailbox, or on the demo, these two are the main buttons. An email you send yourself this way is a real email, even on the staging site, and the opt-out line and postal address are not added for you.
- **Review batch (campaigns set to "In batches"):** when a campaign approves its emails in batches and you have a connected mailbox, a **Review batch** panel at the top of the Queue lists up to 20 of its due emails: the lead, company, address, subject and the first two lines, with the full text one click away. Each has a tick box, ticked to begin with. An email that cannot go is unticked and cannot be ticked, with the reason beside it: a {field} left unfilled, no email address, do not contact, an address on the never-contact list, a banned word, more than one link or HTML, or a lead that is not yours. Read each one, untick any you do not want, then press **Approve N emails** and confirm. Each is checked again on its own and given the mailbox's next free time on one sending day; if that day's limit runs out, the rest say "No room today" and stay in the Queue. To change an email, click the lead: it opens on its own, where you can edit it and approve it alone. Site findings are not offered in the batch list.
- **Waiting to go:** the **Sending from NEXUS** panel under the Queue lists the emails you approved and when each will go. **Cancel** takes one back. In test mode, **Run now** brings one forward so the sending job records it within about five minutes (nothing is sent, and the lead stays at the same step, so it comes back to your Queue). When sending is live, admins and owners see **Send now** instead, which asks first because it sends outside the usual hours. Neither works while sending or the mailbox is paused, or when the mailbox has used up today's sends; NEXUS still checks the lead (do not contact, never-contact list, campaign running) when it goes.
- **Emails approved in test mode stay tests.** An email approved while sending was in test mode is never sent for real, even after sending goes live: at its time it is recorded as a test, not sent. Once sending is live it is marked "approved in test mode: recorded, not sent" in **Waiting to go**, with no **Send now**. To send it for real, **Cancel** it and approve it again.
- **Daily limit:** each mailbox may send 10 emails a day for the first seven days from its first real send, then 20 for the next seven, then 30, then 40 (or less if an admin has set a lower daily cap for that mailbox). Test sends do not count, so a mailbox connected during test mode still starts at 10.
- **Call steps** dial the number. **LinkedIn steps** show **Open LinkedIn profile** when the lead has a saved profile, or **Find on LinkedIn** (a LinkedIn search for the name and company) when not, plus **Copy message** so you can paste the message there.
- Then choose what happened. **Sent**, **No answer**, **Left voicemail** and **Spoke, follow up** move the lead to the next step. **Replied**, **Interested**, **Meeting booked**, **Not interested** and **Wrong person or bad details** stop the sequence and set the lead's status. Every outcome is saved to the Chronicle.
- `Alt` + `1`–`9` picks an outcome from the keyboard, in the order shown.
- **Skip until tomorrow**, **Skip a week** and **Do not contact** are below the outcomes.
- After **Interested** or **Meeting booked**, NEXUS offers to create a Pipeline deal for that person.
- **Leads on hold:** a lead who has replied, where nobody has sorted the reply yet, is left out of the Queue in every campaign, not only the one they replied to. A line under the progress bar says how many of your leads due today are on hold, with **Open Replies**. Sorting the reply (choosing its category, answering it, setting a reminder or marking it handled) releases the lead. A reply sorted as **Asked to stop** keeps the lead on hold for good. If NEXUS itself guessed **Asked to stop**, the lead is on hold from the start: a reminder does not release them, and answering the reply or marking it handled keeps them on hold for good. If they did not ask to stop, change the category first.
- **When the Queue is empty** it says why: how many of your leads are in a campaign but not due yet (and when the next one is due), how many emails you approved are waiting to send, and how many touches due today belong to other people.

Leads with no owner appear in everyone's queue, so assign owners before releasing a wave to a team. The Briefing shows a card when you have outreach touches due today.

#### Replies (business app)
Replies to emails sent from NEXUS appear here, oldest first. Members see the replies that reached their own mailbox; admins and owners see everyone's. Only the person whose mailbox received a reply can answer it. Read the reply, change its category if needed, and answer it with **Send answer**, set a reminder date, or mark the lead never to be contacted again. In test mode an answer is recorded, not sent, and the reply stays open with your answer in it, so you can send it for real once sending is live. Only a really sent answer closes the reply.

NEXUS reads each connected mailbox every few minutes and matches replies and bounces to the emails it sent by conversation. A paused or disconnected mailbox is not read. When it is resumed or connected again, NEXUS reads what came in meanwhile for the emails that mailbox sent in the last 30 days. While a mailbox is read normally, a busy inbox can take a few runs to get through, and nothing is skipped. After a long gap or a reconnect, NEXUS reads only a limited number of messages in one go (up to 1,000 inbox messages listed and 15 read); anything beyond that is not read later, and the run's log says so. So after a long pause also look through the inbox yourself. For older emails, look through the inbox yourself and record any reply on the lead.

Until a reply is sorted, its lead is on hold in every campaign: no email can be approved or sent to them, and the reply says so. Choosing a category yourself, answering, setting a reminder or marking the reply handled sorts it. An answer recorded in test mode does not count, because it was not sent. The category NEXUS guesses does not count: it is only a suggestion. A reply sorted as **Asked to stop** keeps the hold for good; **Never contact again** also marks the lead do not contact. If NEXUS itself guessed **Asked to stop**, the lead is on hold from the start: a reminder does not release them, and answering the reply or marking it handled keeps them on hold for good. If they did not ask to stop, change the category first.

#### Campaigns
A campaign is a sequence of touches for a group of leads.
- **Setup:** name, goal, who it is for (all leads, a saved view or a list) and touches per person per day.
- **Sequence:** up to 12 steps, each with a day, a channel (email, call or LinkedIn), a message or call script and an optional note to the team. Messages can use `{firstName}`, `{name}`, `{company}`, `{title}`, `{website}`, `{myName}` and `{field:Column name}` for extra imported fields, and `{signature}` for where the sending mailbox's signature goes (otherwise it goes at the end).
- **How emails are approved** (business app, admins and owners): **One at a time** (the default) shows each email on its own in the Queue. **In batches** adds the Review batch list for a plain, low-personalisation campaign. Either way a person reads and approves every email before NEXUS sends it, and test mode, Run now, Send now, cancelling, pausing and the checks at sending time work the same. Members see which is set but cannot change it.
- **Days count from one:** Day 1 is the day a lead joins the campaign, Day 2 the day after, and so on. A first step on Day 1 is due as soon as a wave is released; a first step on Day 2 waits until tomorrow. Due days include weekends.
- **Enrolled leads:** the panel above Setup shows how many of the campaign's leads are active, waiting to send, finished or stopped, and the next ten due with their owner, step and due date. **See all** (or **Enrolled leads (N)** at the top) opens the Leads tab filtered to the campaign, with the Campaign step (including when it is due), Next due and Owner columns shown for that visit only; your saved columns do not change. In a large business workspace the panel counts the leads on your device; **See all** asks the server for every lead.
- **On the list of campaigns**, click **enrolled** or **due today** on a card to open its leads; click anywhere else on the card to open the campaign.
- **Waves:** **Release next wave** adds the next batch of leads, best score first, skipping anyone already in the campaign, marked do not contact, or closed out. The panel shows the touches still owed and roughly how many working days that is.
- **Results:** a funnel from enrolled to meeting booked, touches and positive replies per step, and a per-person table.

A campaign must be **started** before its leads appear in anyone's queue, and can be paused at any time.

#### Import
1. Choose a `.csv` or `.xlsx` file with a header row and one lead per row. Any column layout works.
2. Confirm what each column is. NEXUS guesses from the headers; columns it doesn't recognise are kept as extra fields on the lead unless you choose **Do not import**.
3. Optionally apply tags, a list, an owner and a source to every lead in the file.
4. Review the counts (new, updated, repeats merged, skipped) before anything is saved, then import.

People already in the workspace are matched by email, then phone, then name and company. A match only fills in blanks and adds tags and lists; it never overwrites what is recorded. Addresses on the **Never contact** list (Settings) are skipped. Each import is listed under **Recent imports** with **View leads** and **Undo**; undo removes only leads nobody has worked since. In the business app, importing is limited to admins and owners.

---

### Reaching Customers: Message, Call, and Voice Notes

These three actions are available across the app: on contacts, companies, deals, customers, Briefing priorities, and Chronicle steps.

#### Send a WhatsApp Message
![Message composer](./screenshots/composer.png)

1. Click **Message**. The relevant person is already chosen. On a deal with several stakeholders, tap a different person at the top to switch.
2. Tap a template to fill in the message, or write your own. The preview shows how it will look as a WhatsApp bubble.
3. Click **Send on WhatsApp**. WhatsApp opens (the app on a phone, WhatsApp Web on a computer) with that person's chat and your message ready. Tap send there.
4. A copy is saved to the Chronicle as a WhatsApp entry against the person and deal. If you didn't send it after all, use **Undo** in the toast.

**Copy** copies the message for any other channel. **Email**, shown only when the person has an email address, opens your mail app with the same text. If the person has no phone number, **Send on WhatsApp** is greyed out and a note says they have no phone number yet, with **Add phone number** to fill it in.

#### Call Someone
![Call options](./screenshots/call-options.png)

Click **Call** and choose how:
- **Phone call** rings them from your phone's dialler.
- **WhatsApp call** opens their WhatsApp chat; tap the call icon there to ring.
- **Copy number** or **Log a call you already made** are there too.

On a deal with several people, NEXUS first asks who to call. When you return to NEXUS after the call, it asks **How did the call go?** with the person, channel, and duration already filled in. Just add the outcome and save.

#### Voice Notes on the Go
Between meetings or on the road, speak your notes instead of typing them:

| Recording | Review & save |
|---|---|
| ![Recording a voice note](./screenshots/m-voice-recording.png) | ![Reviewing a voice note](./screenshots/m-voice-review.png) |

1. On a phone, tap the purple **mic button** at the bottom right. On a computer, press `V`.
2. Allow microphone access the first time. Speak naturally; your words appear as you talk. **Pause** if you're interrupted, then **Done** when finished.
3. Review the text and fix anything the transcription misheard. Pick who it's about (recent contacts are one tap away), link a deal, and optionally tick **Also plan a next step**.
4. **Save note.** It's stored in the Chronicle as a voice note with the time you recorded it.

> [!NOTE]
> Transcription uses your browser's own speech recognition, so the audio may be processed by your browser's provider; NEXUS itself only receives the text you save. Not every browser has speech recognition. Where it is missing, the sheet becomes a **Quick note**: tap the microphone on your phone's keyboard to dictate instead.

## ⌨️ 4. Keyboard Shortcuts

Shortcuts work when you're not typing in a box:

| Key | Opens or does |
|---|---|
| `1` | **Briefing** |
| `2` | **Pipeline** |
| `3` | **Roster** |
| `4` | **Chronicle** |
| `5` | **Radar** |
| `6` | **Customers** (Customer HQ) |
| `7` | **Outreach** |
| `N` | Creates a new item for the current view |
| `/` | Focuses the current view's search box |
| `V` | Starts a voice note |
| `?` | Shows the shortcut list |
| `Escape` | Closes any open window, deal panel or popup |

Settings has no key; open it from the sidebar.

---

## 🛡️ 5. Backups and Bulk Changes

Where your data lives depends on the site. **On the demo**, everything is stored only in this browser, so a regular backup matters. **In the business app**, your workspace is stored on the server and each device keeps a copy; signing in on a new device brings everything back.

### 5.1 Making a Backup (Export)
1. Open **Settings**.
2. Scroll to the **Data Management** panel.
3. Click **Export All Data**.
4. NEXUS downloads a dated JSON file (for example `nexus-backup-2026-10-22.json`) with every contact, deal, activity, order, tag and setting.
5. Keep the file somewhere safe that your company uses for backups.

### 5.2 Restoring a Backup (Import)
1. Go to **Settings** ➔ **Data Management**.
2. Click **Import Data** and choose your saved JSON backup file.
3. Check the summary of what it holds (for example `12 contacts, 8 deals, 24 activities`).
4. Confirm. Importing replaces the data that is there.

In the business app you don't need this to move to a new machine: just sign in there. Importing a JSON file is for restoring a backup. To add or update records in bulk, use Excel instead (see [5.5](#55-adding-and-updating-records-in-bulk-with-excel)). Only owners can import a backup, and only while the workspace is empty, so a backup is never mixed into live data. To restore over existing data, an owner uses **Clear All Data** first.

### 5.3 Automatic Upgrades
When NEXUS adds new capabilities (such as companies and several people per deal), your existing data is upgraded automatically the next time you open the app:
- Contacts with the same company name are grouped into one company record.
- Each deal's contact becomes its primary stakeholder.
- Older backup files are upgraded the same way when imported.

Before upgrading, NEXUS keeps an untouched copy of your previous data in the browser.

### 5.4 Resetting Demo Data vs. Clearing All Data
- **Reset Demo Data** (demo only): replaces all records with sample data.
- **Clear All Data:** asks you to confirm twice, then erases all records. In the business app only owners can do this, and it clears the workspace for the whole team.

### 5.5 Adding and Updating Records in Bulk with Excel
![The Excel tools in Data Management](./screenshots/excel-panel.png)

For loading a lot of data at once, or tidying many records together, use the **Excel** tools in **Settings ➔ Data Management**. They work with Excel, Numbers and Google Sheets (in Google Sheets, use **File ➔ Download ➔ Microsoft Excel (.xlsx)**).

- **Blank template** downloads an empty workbook ready to fill in.
- **Export with records** downloads everything currently in NEXUS (or in your workspace) as a dated workbook. Edit it and import the same file to make bulk changes.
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

#### Loading a lot of data into a workspace
1. An owner or admin of the workspace signs in and opens **Settings ➔ Data Management**.
2. Choose **Export with records** if the workspace already has data, or **Blank template** if it's empty.
3. Fill in the sheets in this order: **Companies**, **Contacts**, then **Deals**, **Deal people**, **Activities**, **Customers** and **Orders**. Leave the ID column blank for new rows.
4. For big loads, split the work into several files (for example, contacts first, then deals). Each file is previewed on its own, so problems are easier to fix.
5. Choose **Import from Excel**, check the preview, fix any listed rows in the file if needed, and choose **Import N changes**. Teammates see the new records on their next sync.

**Large workspaces:** in a large business workspace (more than about 5,000 leads by default), Excel import is turned off. NEXUS says so and points you to **Outreach ➔ Import**, which checks for existing leads on the server.

**On the demo**, data stays in this browser, which has limited room. Use the business app for large amounts of data.

---

## ❓ 6. Frequently Asked Questions

#### Q: How do I invite colleagues or share data?
**A:** Use the business app at **nexus.snilld.in**. An owner or admin invites the email of each colleague's Google account in **Settings ➔ Team** (see [1.3](#13-your-team-roles-and-invitations)). Everyone then works in the same workspace, and changes sync between them automatically.

#### Q: Will clearing my browser cache delete my CRM data?
**A:** In the business app, no: your workspace is stored on the server. Clearing site data only removes this device's copy and signs you out. Any changes made offline that haven't synced yet would be lost, so reconnect first. On the demo, clearing "Cookies and other site data" removes everything, so export a backup first.

#### Q: Can I work offline?
**A:** Yes. Once the page is loaded, NEXUS works without an internet connection: you can add deals, log calls and look at reports. In the business app your changes sync when you're back online. You need to have signed in on that device at least once.

#### Q: How do I change the currency symbol?
**A:** Go to **Settings ➔ Profile** and type the symbol in **Currency symbol**, for example `$`. Amounts update straight away. Large amounts are still shortened as `L` (lakhs) and `Cr` (crores).

---

## 📞 Support & Feedback
For questions, problems or ideas, ask your workspace owner or admin.
