import {
  APPROVAL_MODES, BATCH_LIMIT, CHANNELS, DEFAULT_DAILY_CAP, approvalModeOf, DISPOSITIONS, campaignStats, dayKey, doNotContactPatch, dueQueue, enrolment, fillMessage,
  logTouch, newCampaign, nextWave, snoozePatch, storedDay, touchesToday,
} from './campaigns.js';
import { findingsFor, findingsInBody, hasFindingParagraph, insertFinding, removeFinding, scannerHref, websiteHref } from './findings.js';
import { leadRows } from './leads-local.js';
import { validateCampaign } from './validation.js';
import { plural } from './view-helpers.js';
import { isSuppressed, lintEmail, signatureProblems } from './mail-lint.js';
import { describeSendTo, onSendToList } from './send-to.js';

const OPEN_STATUSES = ['new', 'working', 'replied', 'interested', 'meeting'];
const queueKey = (item) => `${item.campaign.id}|${item.contact.id}`;

/**
 * Controller for the Campaigns and Queue tabs. Campaigns are ordinary synced records; working the queue
 * writes an activity and updates the contact through the store, so it behaves the same online and offline.
 */
export function createCampaigns({ store, cloud = null, render, toast, confirm, navigate, leadHash, now, openDeal, team }) {
  const api = cloud?.api ?? null;
  const userId = cloud?.state.me.user.id ?? null;
  const myName = () => (cloud ? cloud.firstName() : (store.getSettings().userName !== 'there' ? store.getSettings().userName : '')) || '';
  // checkedKey: the one lead whose site the rep has said they checked today; added: findings put in, per lead, in order.
  const state = { currentKey: null, drafts: {}, subjects: {}, problems: {}, notes: {}, checkedKey: null, added: {}, lastWin: null, waveFor: api ? 'me' : 'anyone', busy: false, error: '' };
  // Sending from NEXUS itself (signed-in workspaces only): the rules, this person's mailbox and the emails waiting to go.
  const mail = { data: null, loading: false, busy: false, error: '', drafts: {}, signatureFor: null, signatureDraft: '', signatureProblems: [] };
  const PENDING = ['scheduled', 'sending'];
  const MAIL_STALE_MS = 30_000;

  async function loadMail() {
    if (!api || mail.loading) return;
    mail.loading = true;
    try {
      mail.data = await api.get('/api/mail');
      mail.loadedAt = Date.now();
      mail.error = '';
    } catch (error) {
      mail.error = error.message || 'Could not load the sending status';
    }
    mail.loading = false;
    render();
  }

  async function mailCall(work, done) {
    if (mail.busy) return;
    mail.busy = true;
    render();
    try {
      const result = await work();
      if (done) done(result);
    } catch (error) {
      toast('error', error.message || 'That did not work. Try again.');
    }
    mail.busy = false;
    await loadMail();
  }

  const pendingKeys = () => new Set((mail.data?.messages || []).filter((message) => PENDING.includes(message.status))
    .map((message) => `${message.campaignId}|${message.contactId}|${message.stepIndex}`));
  const myMailbox = () => (mail.data?.mailboxes || []).find((mailbox) => mailbox.mine && mailbox.status === 'active') || null;
  const slotLabel = (time) => `${new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(time))} Eastern`;

  const campaigns = () => store.read('campaigns');
  const today = () => dayKey(now());

  function update(id, patch) {
    const current = store.peek('campaigns', id);
    if (!current) return false;
    const result = validateCampaign({ ...current, ...patch });
    if (!result.ok) {
      state.error = result.errors[0].message;
      render();
      return false;
    }
    state.error = '';
    store.update('campaigns', id, patch);
    return true;
  }

  function audienceFrom(value) {
    if (value.startsWith('segment:')) {
      const segment = store.peek('segments', value.slice(8));
      return segment ? { ref: value, label: segment.name, filter: segment.filter } : null;
    }
    if (value.startsWith('list:')) {
      const list = store.peek('lists', value.slice(5));
      return list ? { ref: value, label: `List: ${list.name}`, filter: { lists: [list.id] } } : null;
    }
    return { ref: 'all', label: 'All leads', filter: {} };
  }

  async function releaseWave(id) {
    const campaign = store.peek('campaigns', id);
    if (!campaign || state.busy) return;
    const size = Math.max(1, Number(campaign.waveSize) || 50);
    const wave = (campaign.wave || 0) + 1;
    const entry = enrolment(campaign, now(), wave);
    const members = team();
    const owners = state.waveFor === 'each' ? members.map((member) => member.userId) : state.waveFor === 'me' ? [userId] : [null];
    state.busy = true;
    render();
    let added = 0;
    try {
      if (api) {
        await cloud.refresh();
        const audience = campaign.audience?.filter || {};
        for (const owner of owners) {
          const filter = { leadStatus: OPEN_STATUSES, ...audience, notCampaign: id, dnc: 'exclude', ...(owner ? { owners: [owner] } : {}) };
          added += (await api.post('/api/leads/bulk', { filter, action: 'enroll', value: id, entry, limit: size })).updated;
        }
        await cloud.refresh();
      } else {
        const rows = leadRows(store.read('contacts'), []);
        const ids = nextWave(rows, campaign, { size, owners: owners[0] ? owners : null, userId });
        store.transaction(() => {
          for (const contactId of ids) {
            const contact = store.peek('contacts', contactId);
            store.update('contacts', contactId, { outreach: { ...contact.outreach, [id]: entry } });
          }
        });
        added = ids.length;
      }
      if (added) store.update('campaigns', id, { wave });
      toast(added ? 'success' : 'info', added ? `Wave ${wave}: ${plural(added, 'lead')} added to the queue` : 'No more leads in this audience to add');
    } catch (error) {
      toast('error', error?.message || 'The wave could not be released');
    }
    state.busy = false;
    render();
  }

  function currentItem(queue) {
    return queue.find((item) => queueKey(item) === state.currentKey) || queue[0] || null;
  }

  /** Leads on hold because a reply from them has not been sorted yet (or was sorted as asked to stop). From /api/mail. */
  function heldIds() {
    return new Set((mail.data?.held || []).map((entry) => entry.contactId));
  }

  /**
   * Touches due today. A lead whose email for this step is approved and waiting to go is not shown again, and nor is a
   * lead on hold because of a reply: the server would refuse its emails until the reply is sorted on the Replies tab.
   */
  function queueNow() {
    const waiting = pendingKeys();
    const held = heldIds();
    const due = dueQueue(store.read('contacts'), campaigns(), { userId, today: today() });
    return due.filter((item) => !held.has(item.contact.id) && !waiting.has(`${item.campaign.id}|${item.contact.id}|${item.stepIndex}`));
  }

  /** This person's leads that are due today but on hold because of a reply, so the Queue can say why they are missing. */
  function heldDue() {
    const held = heldIds();
    if (!held.size) return 0;
    return new Set(dueQueue(store.read('contacts'), campaigns(), { userId, today: today() })
      .filter((item) => held.has(item.contact.id)).map((item) => item.contact.id)).size;
  }

  /**
   * Why the Queue is empty for this person: their leads that are in a running campaign but not due yet (and the
   * earliest date one falls due), their emails approved and waiting to send, and touches due today that belong to
   * other people. Counted from the leads on this device, the same ones the Queue itself is built from.
   */
  function emptyReasons() {
    const day = today();
    const running = new Set(campaigns().filter((campaign) => campaign.status === 'active').map((campaign) => campaign.id));
    let later = 0;
    let nextDue = '';
    for (const contact of store.read('contacts')) {
      if (contact.doNotContact || (userId && contact.ownerId && contact.ownerId !== userId)) continue;
      for (const [campaignId, entry] of Object.entries(contact.outreach || {})) {
        if (!running.has(campaignId) || entry.state !== 'active' || !entry.nextDueAt || entry.nextDueAt <= day) continue;
        later += 1;
        if (!nextDue || entry.nextDueAt < nextDue) nextDue = entry.nextDueAt;
      }
    }
    const waiting = (mail.data?.messages || []).filter((message) => message.approvedBy === userId && PENDING.includes(message.status)).length;
    const others = userId ? dueQueue(store.read('contacts'), campaigns(), { today: day }).filter((entry) => entry.contact.ownerId && entry.contact.ownerId !== userId).length : 0;
    return { later, nextDue, waiting, others };
  }

  /**
   * The campaign page's "Enrolled leads" panel: the next ten leads due, with owner, step and due date, and how many
   * have an email approved and waiting to send. Built from the leads on this device; `partial` says when that is
   * only this person's working set (a large workspace), so the panel can say so.
   */
  function enrolledLeads(campaign, contacts) {
    const waitingKeys = pendingKeys();
    const members = team();
    const ownerName = (id) => (!id ? 'Unassigned' : id === userId ? 'You' : members.find((member) => member.userId === id)?.name || 'Someone else');
    const active = contacts.filter((contact) => contact.outreach?.[campaign.id]?.state === 'active' && contact.outreach[campaign.id].nextDueAt)
      .map((contact) => {
        const entry = contact.outreach[campaign.id];
        return { id: contact.id, name: contact.name, owner: ownerName(contact.ownerId), step: entry.step, dueAt: entry.nextDueAt, waiting: waitingKeys.has(`${campaign.id}|${contact.id}|${entry.step}`) };
      })
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.name.localeCompare(b.name));
    return { next: active.slice(0, 10), waiting: active.filter((lead) => lead.waiting).length, partial: Boolean(cloud?.partial?.()) };
  }

  /* ── Batch approval: review a list of due emails, approve the ticked ones together ── */

  // Per lead: false when the person unticked it. Results of the last batch, per campaign, until it is replaced.
  const batch = { unticked: new Set(), results: {} };

  /**
   * Why one row cannot be approved, in the words the single view and the server use. Empty when it can.
   * The server checks all of it again; this only stops a person ticking an email that would be refused.
   */
  function batchProblems(item, subject, body) {
    const to = String(item.contact.email || '').trim().toLowerCase();
    const problems = [];
    if (item.contact.ownerId !== userId) problems.push('Only the person who owns a lead can approve its emails. Assign this lead to yourself first.');
    if (item.contact.doNotContact) problems.push('This lead is marked do not contact');
    if (to && isSuppressed(to, store.getSettings().suppression || [])) problems.push('This address is on the never-contact list');
    // An extra field the lead does not have is filled in as nothing, leaving a gap a quick reader may miss.
    const template = `${item.step.subject || ''}\n${item.step.body || ''}`;
    const missing = [...new Set([...template.matchAll(/\{field:([^}]+)\}/g)].filter((match) => !String(item.contact.fields?.[match[1].trim()] ?? '').trim()).map((match) => match[0]))];
    if (missing.length) problems.push(`Fill in or remove: ${missing.join(', ')}.`);
    return [...problems, ...lintEmail({ subject, body, to, settings: mail.data?.settings || {} })];
  }

  /**
   * The "Review batch" panels: one per running batch campaign with email steps due for this person, up to BATCH_LIMIT
   * rows each. Only with a connected mailbox, since the batch is approved for NEXUS to send.
   */
  function batchViews(queue) {
    if (!api || !mail.data?.ready || !myMailbox()) return [];
    const groups = new Map();
    for (const item of queue) {
      if (item.step.channel !== 'email' || approvalModeOf(item.campaign) !== 'batch') continue;
      const rows = groups.get(item.campaign.id) || [];
      if (rows.length >= BATCH_LIMIT) continue;
      const key = queueKey(item);
      const subject = subjectFor(item);
      const body = messageFor(item);
      const problems = batchProblems(item, subject, body);
      rows.push({
        key, contactId: item.contact.id, name: item.contact.name, company: item.contact.company || '', to: item.contact.email || '',
        subject, body, preview: body.split('\n').filter((line) => line.trim()).slice(0, 2), problems,
        ticked: !problems.length && !batch.unticked.has(key),
      });
      groups.set(item.campaign.id, rows);
    }
    // A batch that was just approved keeps its panel, with the results, even when nothing else is due.
    for (const campaignId of Object.keys(batch.results)) if (!groups.has(campaignId)) groups.set(campaignId, []);
    return [...groups].map(([campaignId, rows]) => ({
      campaignId, name: store.peek('campaigns', campaignId)?.name || 'Campaign', rows, mailbox: myMailbox().email,
      ticked: rows.filter((row) => row.ticked).length, busy: mail.busy, results: batch.results[campaignId] || null,
    }));
  }

  function approveBatch(campaignId) {
    const view = batchViews(queueNow()).find((entry) => entry.campaignId === campaignId);
    const rows = view ? view.rows.filter((row) => row.ticked) : [];
    if (!rows.length) return;
    confirm({
      title: `Approve ${plural(rows.length, 'email')}?`,
      message: `Approve ${plural(rows.length, 'email')} in “${view.name}” to go from ${view.mailbox} at its next free times, weekdays 8am to 1pm Eastern. You have read each one in the list.${mail.data?.live ? '' : ` ${testModeNote(rows.map((row) => row.to))}`}`,
      yes: `Approve ${rows.length}`,
      onYes: () => {
        mailCall(
          () => api.post('/api/mail/messages/batch', { items: rows.map((row) => ({ contactId: row.contactId, campaignId, subject: row.subject, body: row.body, findings: [] })) }),
          (result) => {
            const names = new Map(rows.map((row) => [row.contactId, row.name]));
            batch.results[campaignId] = result.results.map((entry) => ({
              name: names.get(entry.contactId) || 'A lead',
              approved: entry.status === 'approved',
              text: entry.status === 'approved' ? `Goes ${slotLabel(entry.message.scheduledFor)}` : [entry.message, ...(entry.problems || [])].join(' '),
            }));
            for (const row of rows) if (result.results.some((entry) => entry.contactId === row.contactId && entry.status === 'approved')) finish(row.key);
            const refused = result.results.length - result.approved;
            toast(result.approved ? 'success' : 'error', `${plural(result.approved, 'email')} approved${refused ? `, ${refused} not approved (see the list)` : ''}.`);
          },
        );
      },
    });
  }

  function subjectFor(item) {
    const key = queueKey(item);
    if (key in state.subjects) return state.subjects[key];
    const company = item.contact.companyId ? store.peek('companies', item.contact.companyId) : null;
    return fillMessage(item.step.subject, { contact: item.contact, company, myName: myName() });
  }

  function approve() {
    const item = currentItem(queueNow());
    if (!item || item.step.channel !== 'email') return;
    const key = queueKey(item);
    mailCall(async () => {
      try {
        const body = messageFor(item);
        const findings = findingsInBody(body, findingsFor(item.contact));
        return await api.post('/api/mail/messages', { contactId: item.contact.id, campaignId: item.campaign.id, subject: subjectFor(item), body, findings });
      } catch (error) {
        // The server said what must change before this can go: show its list under the message.
        if (error.code !== 'needs_changes' && error.status !== 409 && error.status !== 403) throw error;
        return { refused: error };
      }
    }, (result) => {
      if (result.refused) {
        state.problems[key] = result.refused.problems || [result.refused.message];
        return;
      }
      finish(key);
      toast('success', `Approved. It goes ${slotLabel(result.message.scheduledFor)} from ${result.mailbox}.`);
    });
  }

  /**
   * What happens to these emails when sending is not live: on staging with an allow-list, how many really go;
   * otherwise that they are only recorded.
   */
  function testModeNote(addresses) {
    const list = mail.data?.sendTo || [];
    if (!list.length) return 'Test mode is on: they will be recorded, not sent.';
    const real = addresses.filter((address) => onSendToList(list, address)).length;
    return `On staging only emails to ${describeSendTo(list)} are really sent: ${real} of these will be, the rest are recorded, not sent.`;
  }

  /** True when `to` is `mailbox` or a plus-address of it: the same Google account. */
  const sameAccount = (to, mailbox) => {
    const [local, domain] = String(to).trim().toLowerCase().split('@');
    return Boolean(domain) && `${local.split('+')[0]}@${domain}` === String(mailbox).trim().toLowerCase();
  };

  /** Whether an email to this address really goes: always when sending is live; on staging, only to the allow-list. */
  const goesOut = (email) => Boolean(mail.data?.live) || onSendToList(mail.data?.sendTo || [], email);

  function mailView(item) {
    if (!api) return null;
    const data = mail.data;
    const contactName = (id) => store.peek('contacts', id)?.name || 'A lead';
    const mine = (data?.messages || []).filter((message) => message.approvedBy === userId);
    return {
      loaded: Boolean(data),
      error: mail.error,
      busy: mail.busy,
      ready: Boolean(data?.ready),
      live: Boolean(data?.live),
      admin: cloud.isAdmin(),
      settings: data?.settings || null,
      settingsDraft: mail.drafts,
      mailboxes: (data?.mailboxes || []).filter((mailbox) => mailbox.mine || cloud.isAdmin()),
      mailbox: myMailbox(),
      // Whether the mailbox the approval card names has a signature to add under the email.
      signed: Boolean(myMailbox()?.signature),
      signatureFor: mail.signatureFor,
      signatureDraft: mail.signatureDraft,
      signatureProblems: mail.signatureProblems,
      // The Google account "Open in Gmail" should open in: the person's own connected mailbox, if any.
      gmailAccount: (data?.mailboxes || []).find((mailbox) => mailbox.mine && mailbox.status !== 'disconnected')?.email || '',
      staging: cloud.state.me?.environment === 'staging',
      // On staging: the addresses and domains that really get email; whether this lead's email would be one of them.
      sendTo: data?.sendTo || [],
      thisGoes: Boolean(item?.contact.email) && goesOut(item.contact.email),
      // This lead's address reaches the very account that sends to it (puja+lead1@x and mailbox puja@x).
      sameInbox: Boolean(item?.contact.email && myMailbox() && sameAccount(item.contact.email, myMailbox().email)),
      // Bringing a waiting email forward: in test mode its approver (every email listed here) or an admin; when live, admins only.
      canSendNow: data?.live ? cloud.isAdmin() : true,
      ownsLead: item ? item.contact.ownerId === userId : false,
      problems: item ? state.problems[queueKey(item)] || [] : [],
      waiting: mine.filter((message) => PENDING.includes(message.status)).sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor))
        .map((message) => ({ ...message, name: contactName(message.contactId), when: slotLabel(message.scheduledFor) })),
      // What went lately: a real send and a recorded test send are told apart.
      gone: mine.filter((message) => message.status === 'sent' || message.status === 'dry_run')
        .sort((a, b) => String(b.sentAt || b.scheduledFor).localeCompare(String(a.sentAt || a.scheduledFor))).slice(0, 8)
        .map((message) => ({ ...message, name: contactName(message.contactId), when: slotLabel(message.sentAt || message.scheduledFor), real: message.status === 'sent' })),
      trouble: mine.filter((message) => message.status === 'failed' || (message.status === 'cancelled' && message.error !== 'Cancelled by a person')).slice(0, 10)
        .map((message) => ({ ...message, name: contactName(message.contactId) })),
    };
  }

  function messageFor(item) {
    const key = queueKey(item);
    if (key in state.drafts) return state.drafts[key];
    const company = item.contact.companyId ? store.peek('companies', item.contact.companyId) : null;
    return fillMessage(item.step.body, { contact: item.contact, company, myName: myName() });
  }

  function websiteOf(item) {
    const company = item.contact.companyId ? store.peek('companies', item.contact.companyId) : null;
    return String(company?.website || item.contact.fields?.Website || '').trim();
  }

  /**
   * The "What we saw on their site" panel for an email step: the crawl's findings as sentences, which a rep may add
   * only after ticking that they checked the site today. Null on other steps or when the lead has no website.
   */
  function findingsView(item) {
    if (item.step.channel !== 'email') return null;
    const site = websiteOf(item);
    const website = websiteHref(site);
    if (!website) return null;
    const key = queueKey(item);
    const body = messageFor(item);
    const added = state.added[key] || [];
    return {
      website,
      scanner: scannerHref(mail.data?.settings?.scannerUrl, site),
      checked: state.checkedKey === key,
      items: findingsFor(item.contact).map((finding) => ({
        ...finding,
        added: added.includes(finding.kind),
        removable: added.includes(finding.kind) && hasFindingParagraph(body, finding.sentence),
      })),
    };
  }

  function addFinding(kind, remove = false) {
    const item = currentItem(queueNow());
    if (!item) return;
    const key = queueKey(item);
    const findings = findingsFor(item.contact);
    const finding = findings.find((entry) => entry.kind === kind);
    if (!finding) return;
    const added = state.added[key] || [];
    if (remove) {
      // Edited since it was added: the text is the rep's now, so leave it and drop the stale Remove button.
      if (!hasFindingParagraph(messageFor(item), finding.sentence)) {
        render();
        return;
      }
      state.drafts[key] = removeFinding(messageFor(item), finding.sentence);
      state.added[key] = added.filter((entry) => entry !== kind);
    } else {
      if (state.checkedKey !== key || added.includes(kind)) return;
      const earlier = findings.filter((entry) => added.includes(entry.kind)).map((entry) => entry.sentence);
      state.drafts[key] = insertFinding(messageFor(item), finding.sentence, earlier);
      state.added[key] = [...added, kind];
    }
    render();
  }

  function finish(key) {
    delete state.drafts[key];
    delete state.added[key];
    if (state.checkedKey === key) state.checkedKey = null;
    delete state.subjects[key];
    delete state.problems[key];
    delete state.notes[key];
    state.currentKey = null;
  }

  function log(disposition) {
    const item = currentItem(queueNow());
    if (!item || !DISPOSITIONS.some((entry) => entry.id === disposition)) return;
    const key = queueKey(item);
    const { patch, activity } = logTouch({
      contact: item.contact, campaign: item.campaign, disposition, now: now(), userId, note: (state.notes[key] || '').trim(), message: messageFor(item),
    });
    finish(key);
    state.lastWin = ['interested', 'meeting'].includes(disposition) ? { contactId: item.contact.id, name: item.contact.name } : null;
    store.transaction(() => {
      store.create('activities', activity);
      store.update('contacts', item.contact.id, patch);
    });
  }

  return {
    state,

    /** How many touches are waiting for this person today (shown on the tab). */
    dueCount: () => queueNow().length,

    campaignsView(route) {
      const contacts = store.read('contacts');
      const activities = store.read('activities');
      const withStats = (campaign) => ({ campaign, stats: campaignStats(campaign, contacts, activities, { today: today() }) });
      const selected = route.params.c ? store.peek('campaigns', route.params.c) : null;
      if (selected && api && !mail.data && !mail.loading && !mail.error) loadMail();
      return {
        list: campaigns().map(withStats),
        detail: selected ? { ...withStats(selected), leads: enrolledLeads(selected, contacts) } : null,
        segments: store.read('segments'),
        lists: store.read('lists'),
        waveFor: state.waveFor,
        // Only admins and owners choose how a campaign's emails are approved, and only where NEXUS sends them.
        approval: api ? { canChange: cloud.isAdmin(), modes: APPROVAL_MODES } : null,
        busy: state.busy,
        error: state.error,
      };
    },

    queueView() {
      // Reloaded when older than half a minute too, so a reply sorted on the Replies tab releases its lead here.
      if (api && !mail.loading && !mail.error && (!mail.data || Date.now() - (mail.loadedAt || 0) > MAIL_STALE_MS)) loadMail();
      const queue = queueNow();
      const item = currentItem(queue);
      const done = touchesToday(store.read('activities'), { userId, today: today() });
      const cap = Math.max(DEFAULT_DAILY_CAP, ...campaigns().filter((campaign) => campaign.status === 'active').map((campaign) => Number(campaign.dailyCap) || 0));
      let current = null;
      if (item) {
        const key = queueKey(item);
        const company = item.contact.companyId ? store.peek('companies', item.contact.companyId) : null;
        current = {
          ...item,
          key,
          company,
          subject: subjectFor(item),
          message: messageFor(item),
          note: state.notes[key] || '',
          findings: findingsView(item),
          history: store.read('activities').filter((activity) => activity.contactId === item.contact.id && activity.status === 'done')
            .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 4),
        };
      }
      return { queue, current, done, cap, held: heldDue(), mail: mailView(item), batches: batchViews(queue), lastWin: state.lastWin, why: item ? null : emptyReasons(), anyActive: campaigns().some((campaign) => campaign.status === 'active'), anyCampaign: campaigns().length > 0 };
    },

    handleAction(action, el) {
      const id = el.dataset.id;
      switch (action) {
        case 'campaign-new': {
          const created = store.create('campaigns', newCampaign());
          navigate(`#/outreach?tab=campaigns&c=${created.id}`);
          return true;
        }
        case 'campaign-open': state.error = ''; navigate(`#/outreach?tab=campaigns&c=${id}`); return true;
        case 'campaign-back': state.error = ''; navigate('#/outreach?tab=campaigns'); return true;
        case 'campaign-status': update(id, { status: el.dataset.status }); return true;
        case 'campaign-add-step': {
          const campaign = store.peek('campaigns', id);
          const last = campaign.steps[campaign.steps.length - 1];
          update(id, { steps: [...campaign.steps, { dayOffset: (last?.dayOffset || 0) + 3, channel: 'email', subject: '', body: '', instructions: '' }] });
          return true;
        }
        case 'campaign-remove-step': {
          const campaign = store.peek('campaigns', id);
          if (campaign.steps.length <= 1) return true;
          update(id, { steps: campaign.steps.filter((_, index) => index !== Number(el.dataset.index)) });
          return true;
        }
        case 'campaign-delete': {
          const campaign = store.peek('campaigns', id);
          if (!campaign) return true;
          confirm({
            title: 'Delete campaign?',
            message: `Delete “${campaign.name}”? Its leads leave the queue. Touches already logged stay in the Chronicle.`,
            yes: 'Delete',
            onYes: () => {
              store.delete('campaigns', id);
              navigate('#/outreach?tab=campaigns');
            },
          });
          return true;
        }
        case 'campaign-wave': releaseWave(id); return true;
        case 'campaign-leads':
          // "due today" on a card: the leads still moving through the campaign (each row shows when it is due).
          navigate(leadHash(el.dataset.scope === 'due'
            ? { filter: { campaign: id, campaignState: 'active' }, show: 'campaign' }
            : { filter: { campaign: id }, show: 'campaign' }));
          return true;
        case 'queue-pick': state.currentKey = el.dataset.key; state.checkedKey = null; render(); return true;
        case 'finding-add': addFinding(el.dataset.kind); return true;
        case 'finding-remove': addFinding(el.dataset.kind, true); return true;
        case 'queue-log': log(el.dataset.disposition); return true;
        case 'queue-snooze': {
          const item = currentItem(queueNow());
          if (!item) return true;
          finish(queueKey(item));
          store.update('contacts', item.contact.id, snoozePatch(item.contact, item.campaign.id, now(), Number(el.dataset.days) || 1));
          return true;
        }
        case 'queue-dnc': {
          const item = currentItem(queueNow());
          if (!item) return true;
          confirm({
            title: 'Mark do not contact?',
            message: `${item.contact.name} will leave every campaign and will not appear in any queue again.`,
            yes: 'Do not contact',
            onYes: () => {
              finish(queueKey(item));
              store.update('contacts', item.contact.id, doNotContactPatch(item.contact));
            },
          });
          return true;
        }
        case 'queue-copy': {
          const item = currentItem(queueNow());
          if (item) {
            Promise.resolve(navigator.clipboard?.writeText(messageFor(item))).then(() => toast('success', 'Message copied'), () => toast('error', 'Could not copy. Select the text and copy it yourself.'));
          }
          return true;
        }
        case 'queue-create-deal': {
          const win = state.lastWin;
          state.lastWin = null;
          if (win) openDeal(win.contactId);
          return true;
        }
        case 'queue-dismiss-win': state.lastWin = null; render(); return true;
        case 'mail-approve': approve(); return true;
        case 'batch-approve': approveBatch(id); return true;
        case 'mail-connect': window.location.assign('/auth/mail/connect'); return true;
        case 'mail-refresh': mail.error = ''; loadMail(); return true;
        case 'mail-cancel':
          mailCall(() => api.post(`/api/mail/messages/${encodeURIComponent(id)}/cancel`), () => toast('info', 'Email cancelled. The lead is back in your queue.'));
          return true;
        case 'mail-send-now': {
          const message = (mail.data?.messages || []).find((entry) => entry.id === id);
          if (!message) return true;
          const go = () => mailCall(() => api.post(`/api/mail/messages/${encodeURIComponent(id)}/send-now`), () => toast('success', mail.data?.live
            ? 'It will go within about five minutes.'
            : goesOut(message.to)
              ? 'It will really be sent within about five minutes: the address is on the staging test list.'
              : 'It will be recorded as a test send within about five minutes. Nothing is sent.'));
          if (!mail.data?.live) go();
          else {
            const name = store.peek('contacts', message.contactId)?.name || 'this lead';
            confirm({ title: 'Send now?', message: `Send this email to ${name} now, outside the usual sending hours?`, yes: 'Send now', onYes: go });
          }
          return true;
        }
        case 'mail-mailbox':
          mailCall(() => api.patch(`/api/mail/mailboxes/${encodeURIComponent(id)}`, { status: el.dataset.status }));
          return true;
        case 'mail-signature': {
          const mailbox = (mail.data?.mailboxes || []).find((entry) => entry.id === id);
          if (!mailbox) return true;
          Object.assign(mail, { signatureFor: mailbox.id, signatureDraft: mailbox.signature || '', signatureProblems: [] });
          render();
          return true;
        }
        case 'mail-signature-cancel':
          Object.assign(mail, { signatureFor: null, signatureDraft: '', signatureProblems: [] });
          render();
          return true;
        case 'mail-signature-save': {
          // The server checks it again; this only says what is wrong without a round trip.
          mail.signatureProblems = signatureProblems(mail.signatureDraft);
          if (mail.signatureProblems.length) {
            render();
            return true;
          }
          const signature = mail.signatureDraft;
          mailCall(() => api.patch(`/api/mail/mailboxes/${encodeURIComponent(id)}`, { signature }), () => {
            Object.assign(mail, { signatureFor: null, signatureDraft: '', signatureProblems: [] });
            toast('success', signature.trim() ? 'Signature saved. It goes under the emails you approve from now on.' : 'Signature removed.');
          });
          return true;
        }
        case 'mail-disconnect':
          confirm({
            title: 'Disconnect this mailbox?',
            message: 'NEXUS will stop sending from it, and emails still waiting to go from it are cancelled.',
            yes: 'Disconnect',
            onYes: () => mailCall(() => api.del(`/api/mail/mailboxes/${encodeURIComponent(id)}`), (result) => toast('info', `Mailbox disconnected. ${plural(result.cancelled, 'waiting email')} cancelled.`)),
          });
          return true;
        case 'mail-save-settings':
          mailCall(() => api.patch('/api/mail/settings', mail.drafts), () => {
            mail.drafts = {};
            toast('success', 'Sending settings saved');
          });
          return true;
        case 'mail-pause-all':
          mailCall(() => api.patch('/api/mail/settings', { paused: el.dataset.paused === 'true' }));
          return true;
        default: return false;
      }
    },

    handleInput(el) {
      if (el.hasAttribute('data-queue-message')) {
        state.drafts[el.dataset.queueMessage] = el.value;
        return true;
      }
      if (el.hasAttribute('data-queue-subject')) {
        state.subjects[el.dataset.queueSubject] = el.value;
        return true;
      }
      if (el.hasAttribute('data-mail-signature')) {
        mail.signatureDraft = el.value;
        return true;
      }
      if (el.hasAttribute('data-mail-setting')) {
        mail.drafts[el.dataset.mailSetting] = el.value;
        return true;
      }
      if (el.hasAttribute('data-queue-note')) {
        state.notes[el.dataset.queueNote] = el.value;
        return true;
      }
      return el.hasAttribute('data-campaign-field') || el.hasAttribute('data-campaign-step');
    },

    handleChange(el) {
      if (el.hasAttribute('data-batch-tick')) {
        if (el.checked) batch.unticked.delete(el.dataset.batchTick);
        else batch.unticked.add(el.dataset.batchTick);
        render();
        return true;
      }
      if (el.hasAttribute('data-finding-check')) {
        // The tick holds for this one lead only: opening another lead clears it.
        state.checkedKey = el.checked ? el.dataset.findingCheck : null;
        render();
        return true;
      }
      if (el.hasAttribute('data-wave-for')) {
        state.waveFor = el.value;
        return true;
      }
      const id = el.dataset.campaignId;
      const field = el.dataset.campaignField;
      if (id && field) {
        if (field === 'audience') {
          const audience = audienceFrom(el.value);
          if (audience) update(id, { audience });
        } else if (field === 'dailyCap' || field === 'waveSize') update(id, { [field]: Math.min(1000, Math.max(1, Math.round(Number(el.value)) || 1)) });
        else update(id, { [field]: el.value.trim() });
        return true;
      }
      if (id && el.dataset.campaignStep != null) {
        const campaign = store.peek('campaigns', id);
        const index = Number(el.dataset.campaignStep);
        const key = el.dataset.key;
        let value = el.value;
        if (key === 'dayOffset') value = storedDay(value);
        if (key === 'channel' && !CHANNELS.includes(value)) return true;
        update(id, { steps: campaign.steps.map((step, at) => (at === index ? { ...step, [key]: value } : step)) });
        return true;
      }
      return false;
    },
  };
}
