import {
  CHANNELS, DEFAULT_DAILY_CAP, DISPOSITIONS, campaignStats, dayKey, doNotContactPatch, dueQueue, enrolment, fillMessage,
  logTouch, newCampaign, nextWave, snoozePatch, touchesToday,
} from './campaigns.js';
import { leadRows } from './leads-local.js';
import { validateCampaign } from './validation.js';
import { plural } from './view-helpers.js';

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
  const state = { currentKey: null, drafts: {}, notes: {}, lastWin: null, waveFor: api ? 'me' : 'anyone', busy: false, error: '' };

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

  function queueNow() {
    return dueQueue(store.read('contacts'), campaigns(), { userId, today: today() });
  }

  function messageFor(item) {
    const key = queueKey(item);
    if (key in state.drafts) return state.drafts[key];
    const company = item.contact.companyId ? store.peek('companies', item.contact.companyId) : null;
    return fillMessage(item.step.body, { contact: item.contact, company, myName: myName() });
  }

  function finish(key) {
    delete state.drafts[key];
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
      return {
        list: campaigns().map(withStats),
        detail: selected ? withStats(selected) : null,
        segments: store.read('segments'),
        lists: store.read('lists'),
        waveFor: state.waveFor,
        busy: state.busy,
        error: state.error,
      };
    },

    queueView() {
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
          subject: fillMessage(item.step.subject, { contact: item.contact, company, myName: myName() }),
          message: messageFor(item),
          note: state.notes[key] || '',
          history: store.read('activities').filter((activity) => activity.contactId === item.contact.id && activity.status === 'done')
            .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 4),
        };
      }
      return { queue, current, done, cap, lastWin: state.lastWin, anyActive: campaigns().some((campaign) => campaign.status === 'active'), anyCampaign: campaigns().length > 0 };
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
        case 'campaign-leads': navigate(leadHash({ filter: { campaign: id } })); return true;
        case 'queue-pick': state.currentKey = el.dataset.key; render(); return true;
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
        default: return false;
      }
    },

    handleInput(el) {
      if (el.hasAttribute('data-queue-message')) {
        state.drafts[el.dataset.queueMessage] = el.value;
        return true;
      }
      if (el.hasAttribute('data-queue-note')) {
        state.notes[el.dataset.queueNote] = el.value;
        return true;
      }
      return el.hasAttribute('data-campaign-field') || el.hasAttribute('data-campaign-step');
    },

    handleChange(el) {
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
        if (key === 'dayOffset') value = Math.min(365, Math.max(0, Math.round(Number(value)) || 0));
        if (key === 'channel' && !CHANNELS.includes(value)) return true;
        update(id, { steps: campaign.steps.map((step, at) => (at === index ? { ...step, [key]: value } : step)) });
        return true;
      }
      return false;
    },
  };
}
