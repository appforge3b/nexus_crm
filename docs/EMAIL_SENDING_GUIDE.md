# NEXUS: Email Sending Guide

This guide is for everyone who sends campaign email from NEXUS, and for the admins who set up the mailboxes. It explains how to keep our email arriving in inboxes instead of spam folders, what NEXUS already enforces for you, and what is left to your judgement.

How to use the Queue, Replies and Campaigns screens is in the [User Guide](USER_GUIDE.md). Setting up staging and testing a send end to end is in the [Operator Guide](OPERATOR_GUIDE.md).

---

## 1. The short version

1. Send from a dedicated outreach mailbox on an outreach domain, never from the main company domain.
2. Each mailbox sends at most 40 emails a day, and a new mailbox takes three weeks to get there. To send more, add mailboxes; never push one mailbox harder.
3. Write short, plain emails to one person about their own situation. One link at most.
4. Read every email before you approve it. You are the last check.
5. Answer replies the same day. Honour every "no thanks" at once and for good.
6. Never write "compliant", "certified", "guaranteed" or "lawsuit-proof".
7. If bounces or spam placement go up, stop and tell an admin. Do not send through it.

---

## 2. Why this matters

Mail providers such as Google and Microsoft decide where our email lands by the reputation of the sending domain and mailbox. Reputation is built slowly by sending small volumes of email that people open and answer. It is lost quickly by bounces, by people marking email as spam, and by sudden jumps in volume.

A mailbox with a poor reputation lands in spam for everyone, including the leads who would have been interested. Recovering takes weeks. Almost every rule in this guide exists to protect that reputation.

---

## 3. Mailboxes and domains (admins)

### Use separate outreach domains
- Send campaign email from an outreach domain that looks like ours but is not the main one (for example a `.co` or `get…` variant). If an outreach domain gets a poor reputation, the main domain's everyday email is unaffected.
- Point the outreach domain's website address at the main site, so a lead who looks it up sees a real business.
- Keep to three to five mailboxes per outreach domain. Add another domain before adding a sixth mailbox.

### Set up the three DNS records on every sending domain
Do this before the first email is sent. Without them, most email goes to spam.

| Record | What it does |
| --- | --- |
| **SPF** | Says which servers may send email for the domain. For Google Workspace: `v=spf1 include:_spf.google.com ~all`. |
| **DKIM** | Signs each email so the receiver can check it was not altered. Generate the key in the Google Admin console (Apps ➔ Google Workspace ➔ Gmail ➔ Authenticate email), add it to DNS, then press **Start authentication**. |
| **DMARC** | Tells receivers what to do when SPF or DKIM fails, and where to send reports. Start with `v=DMARC1; p=none; rua=mailto:<a mailbox you read>` and tighten to `quarantine` after a few clean weeks. |

Check the result by sending one email to a Gmail address, opening **Show original**, and confirming SPF, DKIM and DMARC all say **PASS**.

### Make each mailbox look like a real person
- A real first and last name, a profile photo, and a short signature. Gmail does not add its own signature to email NEXUS sends, so each person also saves their signature on their mailbox line in NEXUS (**Add signature**). NEXUS adds it under every email from that mailbox and under answers to replies.
- Use it by hand for a few days before connecting it: send and receive some ordinary email.
- One mailbox per person where possible, so replies reach the person who wrote.

### Plan for the ramp
Each mailbox has its own three-week ramp (see the next section). It starts on the day the mailbox first really sends an email, not on the day it was connected, and test sends do not count. Connecting early does not shorten it, so plan the first three weeks of each new mailbox at lower volume.

---

## 4. Volume: what NEXUS enforces

These limits are built in. They are not settings, and they are not a target to work around.

| Rule | Value |
| --- | --- |
| Daily limit per mailbox, first seven days (from its first real send) | 10 emails |
| Days 8 to 14 | 20 |
| Days 15 to 21 | 30 |
| From day 22 | 40 (the ceiling) |
| Lower cap set by an admin | Each step stops at that mailbox's own daily cap (1 to 40) |
| Sending hours | Weekdays, 8am to 1pm US Eastern |
| Spacing | Emails are spread evenly across the window, not sent in a burst |
| Per run of the sending job | At most 5 emails every 5 minutes in total, shared by every workspace on the server |

An admin can set a lower daily limit on a mailbox, never a higher one.

### Sending more means more mailboxes
The limit is per mailbox, so total volume is the number of warmed-up mailboxes times 40.

| Mailboxes | Emails per day | Per week |
| --- | ---: | ---: |
| 1 | 40 | 200 |
| 3 | 120 | 600 |
| 5 | 200 | 1,000 |
| 10 | 400 | 2,000 |

One person can connect more than one mailbox. A first email goes from whichever of that person's mailboxes has the earliest free time, so a batch spreads across them within each one's daily limit. A follow-up goes from the mailbox that sent that lead the earlier email in the campaign (see Follow-ups). Each address can be connected once per workspace.

Only add volume as fast as the team can answer replies the same day. Unanswered replies waste the leads that cost the most to get.

---

## 5. The list

Who you send to matters more than what you write.

- **Only business addresses that the business itself published.** No bought lists, no guessed addresses, no personal webmail addresses for a business contact where a business address exists.
- **Clean the list before importing.** Remove addresses with obvious typos, duplicates, and businesses that have closed.
- **Prefer a named person over a shared inbox** (`info@`, `office@`) when the site gives one. Never write to `finance@`, `billing@`, `support@`, `careers@` or similar; they are the wrong desk and often report unknown senders as spam.
- **Start each campaign with a small first wave** of the best-matched leads. Watch bounces and replies for a few days before releasing more.
- **Bounces:** NEXUS marks a lead do not contact when its email bounces. If more than about 2 in 100 bounce, stop releasing waves and have the list checked.
- **The never-contact list is permanent.** An address or a whole domain on it is refused at approval and again at sending. Add to it freely. Any member can edit the list in Settings, so our rule is: ask an admin before removing anything.

---

## 6. Writing the email

### What NEXUS checks before you can approve
An email cannot be approved until all of these pass:

- Plain text only, no HTML.
- One link at most, counting a link in the mailbox's signature. (NEXUS has no way to attach a file, so there are never attachments.)
- A subject line of one line, 120 characters or fewer.
- No unfilled fields such as `{firstName}` left in the text.
- None of the words **compliant**, **certified**, **guaranteed**, **lawsuit-proof**. We never promise those.
- The lead has a valid email address, is not marked do not contact, and is not on the never-contact list.
- The lead has no reply waiting to be sorted on the Replies tab, and no reply sorted as **Asked to stop**, in any campaign.
- The message is at most 6,000 characters with the signature, not counting the opt-out line and postal address.
- The mailbox's signature passes the same checks. A problem that only the signature causes says so: *This comes from the signature of …*
- An admin has saved the business postal address. The opt-out line has a default wording: *If you would rather not hear from me, reply "no thanks" and I will not write again.* An admin can change it; if it is ever saved empty, no email can be approved until it is filled in again. NEXUS adds both under every email.
- The campaign is running, sending is not paused for the workspace, and you have your own connected, active mailbox.

### What is left to you
- **Keep it short.** Under about 120 words. A busy person should be able to read it without scrolling.
- **Write to one person.** Use their name and something true about their own business or website. If the email would read the same sent to anyone, it will be treated like spam.
- **One clear, small ask.** A question they can answer in a line works better than a request for a meeting.
- **A plain subject.** Lower case, a few words, no "RE:" or "FWD:" tricks, no capitals, no exclamation marks.
- **Avoid sales language** that spam filters and people both react to: "free", "act now", "limited time", "100%", money amounts in the first email.
- **No images, no tracking pixels, no link shorteners.** If you include a link, use the full address of our own site.
- **Say only what you have checked.** If you mention a problem with their website, look at the site first. Never state or imply a legal conclusion about their business.
- **Vary the wording.** Hundreds of identical emails from one mailbox are a spam signal. Use the fields, and edit the opening line when you have something specific.

### Follow-ups
- A follow-up goes from the same mailbox as the earlier email to that lead in the campaign, even if another of your mailboxes is free sooner, so it lands in the same conversation from the same address. Only if that mailbox is paused, disconnected or no longer yours does it go from another of your mailboxes, as a new conversation. You can leave its subject blank: NEXUS then uses "Re:" and the subject of the last email really sent to that lead in that campaign from that mailbox (it does not add a second "Re:" if that subject already starts with one). If no earlier email was sent from that mailbox, a blank subject is refused and you need to write one.
- Two or three follow-ups, several working days apart, is enough. Stop after that.
- Make each follow-up shorter than the one before, and add something new rather than "just checking in".

---

## 7. Approving and sending

- **Read before you approve, every time.** Check the name, the company, and that every field was filled in sensibly. A wrong name does more damage than a missed email.
- **Batch approval** ("In batches" campaigns) is for plain campaigns with little personalisation. Each email is still listed for you to read; untick anything that looks wrong and fix it on its own.
- **Only the lead's owner can approve its emails.** It goes from the owner's own mailbox, so replies come back to the person who wrote.
- **Send now** (admins, when sending is live) sends outside the normal hours. Use it for a single email with a reason, never to push volume.
- **Open in Gmail / Open in my mail app** sends a real email from your own mail program. NEXUS does not add the opt-out line or postal address to those, does not count them against the daily limit, and cannot track the reply. Use them rarely, and add the opt-out line yourself.

---

## 8. Replies and opt-outs

- **Answer the same working day.** A reply is the best signal a mailbox can earn, and a fast answer is how leads turn into meetings.
- **A reply stops that lead's campaign** automatically, so they do not get the next step while you are talking. NEXUS reads each mailbox every few minutes. A paused or disconnected mailbox is not read; once it is resumed or connected again, NEXUS reads the replies and bounces that came in meanwhile for emails it sent in the last 30 days. Anything older has to be checked in the inbox by hand. After a long gap or a reconnect, NEXUS reads only a limited number of messages in one go (up to 1,000 inbox messages listed and 15 read); anything beyond that is not read later, and the run's log says so. So after a long pause also look through the inbox yourself.
- **A reply nobody has sorted puts the lead on hold in every campaign.** Nothing more can be approved or sent to them, in any campaign, until someone reads the reply and sorts it (chooses its category, answers it, sets a reminder or marks it handled; an answer recorded in test mode does not count). The category NEXUS guesses does not release the hold. A reply sorted as **Asked to stop** keeps the lead on hold for good. If NEXUS itself guessed **Asked to stop**, the lead is on hold from the start: a reminder does not release them, and answering the reply or marking it handled keeps them on hold for good. If they did not ask to stop, change the category first. This is why opt-outs worded in ways NEXUS does not recognise still stop all email until a person has read them.
- **"No", "remove me", "stop", or anything like it:** press **Never contact again**. Do not argue, do not send a last email. This is a legal requirement as well as good practice.
- **Out-of-office and automatic replies** are not answers. NEXUS ignores the ones that mark themselves as automatic (most mail systems do this), so the campaign carries on. It does not read the text, so one that is not marked is treated as a reply and stops the campaign. NEXUS cannot put a stopped lead back into the same campaign. If you see one in Replies and the person is simply away, change the reply's category to **Not now**, pick a date after today under **Remind me on**, and press **Remind me**. The reply moves to **Coming back later** and returns to your list on that day, when you follow up by hand. The reminder control only shows for the **Not now** category.
- **An angry reply** is handled the same as an opt-out. Tell an admin if it mentions a complaint or a regulator.
- Opt-outs are honoured across every campaign and every mailbox in the workspace. An address added to the never-contact list stays there even if someone saves the settings from an older copy at the same moment.

---

## 9. Watching for trouble

Check these weekly, per mailbox:

| Sign | Healthy | Act when |
| --- | --- | --- |
| Bounces | Under 2 in 100 | Over 2 in 100: stop new waves, check the list |
| Replies of any kind | 3 or more in 100 | Under 1 in 100 for two weeks: review the message and the list |
| "Remove me" replies | A few in 100 | Rising week on week: the list or the message is off target |
| Test email to your own Gmail and Outlook addresses | Lands in the inbox | Lands in spam: pause that mailbox |

If a mailbox starts landing in spam:

1. **Pause it** in NEXUS. You can pause your own mailbox; an admin can pause any mailbox or all sending. NEXUS also pauses a mailbox on its own when at least 3 of its emails, and at least 5 in every 100, bounced in the last 7 days. It stays paused until its owner or an admin resumes it.
2. Check SPF, DKIM and DMARC still pass.
3. Rest it for one to two weeks, using it only for ordinary person-to-person email.
4. Restart low and build up again. NEXUS does not restart the weekly ramp by itself: the mailbox's daily limit has to be set to 10 by hand and raised week by week. Only an admin may change it, and there is no screen for it yet, so ask whoever runs NEXUS to set it.

Google's own figures for the domain are in Google Postmaster Tools (free; an admin adds the domain once). Keep the reported spam rate under 0.1%, and never let it reach 0.3%.

---

## 10. The law, briefly

This is a working summary, not legal advice. Ask before doing anything it does not cover.

**United States (CAN-SPAM).** Every email must be honest about who sent it, have a subject that matches the content, include our postal address, and give a way to opt out that we honour promptly and permanently. NEXUS adds the address and the opt-out line; you supply the honesty.

**Canada (CASL).** The rules are stricter: in most cases you need consent before sending. One narrow basis is an address the business itself published without a "no solicitation" note, where the email relates to the person's role. Our Canadian lists record where each address was published for this reason. **No Canadian campaign email is to be sent until legal counsel has confirmed the basis and the footer wording.**

**Everywhere.** Never claim or imply that a prospect is breaking the law, and never promise that our work makes them compliant, certified or safe from legal action.

---

## 11. Testing without emailing real people

Use the staging site. Emails approved in NEXUS there are really sent only to the addresses and domains on the staging allow-list (our own test inboxes), and everything else is recorded without sending. An answer in Replies is really sent only when the person who replied is on that list. **Open in Gmail** and **Open in my mail app** are the exception: they send a real email from your own mail program to whatever address the lead has, on staging too. The Operator Guide has the end-to-end checklist. Never test a campaign by sending it to real leads in production.

---

## 12. Before a campaign goes live

- [ ] SPF, DKIM and DMARC pass for every sending domain.
- [ ] Every mailbox has a name, photo and signature, and is connected in NEXUS.
- [ ] The business postal address and opt-out line are saved in the sending settings.
- [ ] The list was cleaned, and a small first wave is chosen.
- [ ] The first email and each follow-up were read aloud by someone other than the writer.
- [ ] A test send on staging arrived in the inbox, and a reply came back into NEXUS.
- [ ] Emails approved while sending was in test mode are cancelled and approved again after the switch. If left, they are recorded as test sends and never sent for real.
- [ ] Whoever runs NEXUS has set sending to live on both the site and the sending job (the README has the steps).
- [ ] No mailbox was paused or disconnected for more than 30 days after sending from it. If one was, its inbox was checked by hand for replies and bounces to those older emails.
- [ ] Someone is named to answer replies each working day.
- [ ] For a Canadian campaign: counsel has signed off.
