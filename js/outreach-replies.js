import { dayKey, fillMessage } from './campaigns.js';

/** The same categories as server/mail/triage.js, in the order a rep picks from. */
export const REPLY_CATEGORIES = ['interested', 'question', 'not_now', 'not_interested', 'wrong_person', 'opt_out', 'other'];
export const REPLY_CATEGORY_LABELS = {
  interested: 'Interested',
  question: 'Question',
  not_now: 'Not now',
  not_interested: 'Not interested',
  wrong_person: 'Wrong person',
  opt_out: 'Asked to stop',
  other: 'Other',
};
export const HANDLED_LABELS = {
  answered: 'Answered',
  no_answer_needed: 'No answer needed',
  opt_out: 'Never contact again',
  not_interested: 'Not interested',
  wrong_person: 'Wrong person',
  meeting: 'Meeting booked',
};
/** Categories that get a suggested answer to edit and send. */
export const ANSWERS = ['interested', 'question', 'other'];
const STALE_MS = 60_000;

/** A short starting point for an answer. The rep edits it; nothing is sent until they press Send answer. */
export function suggestedAnswer(category, { leadName = '', myName = '', signed = false } = {}) {
  const hi = fillMessage('Hi {firstName},', { contact: { name: leadName } });
  // With a mailbox signature the name comes from the signature, added underneath when the answer is sent.
  const sign = myName && !signed ? `Best regards,\n${myName}` : 'Best regards,';
  if (category === 'interested') {
    return `${hi}\n\nThank you for getting back to me. I would be glad to set up a short call. Which day and time this week suit you (US Eastern)? I will send a calendar invite.\n\n${sign}`;
  }
  return `${hi}\n\nThank you for your reply.\n\n\n\nIf it is easier, I am happy to go through this on a short call. Would 15 minutes this week work for you?\n\n${sign}`;
}

/** "12 min", "2 h 5 min", "3 days". */
export function waitingFor(fromIso, now) {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(fromIso)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  return `${Math.floor(minutes / 1440)} days`;
}

/**
 * Controller for the Replies tab: replies to campaign emails, kept on the server (server/mail/replies.js).
 * Only signed-in workspaces have it. Reply text is untrusted and is only ever drawn escaped.
 */
export function createReplies({ cloud = null, render, toast, confirm, openDeal, openLead, now }) {
  const api = cloud?.api ?? null;
  const state = {
    replies: null, live: false, sendTo: [], loadedAt: 0, loading: false, error: '', busy: null,
    drafts: {}, dates: {}, problems: {}, lastWin: null, showHandled: false, handled: null,
  };

  async function load() {
    if (!api || state.loading) return;
    state.loading = true;
    try {
      const result = await api.get('/api/mail/replies');
      state.replies = result.replies || [];
      state.live = Boolean(result.live);
      state.sendTo = Array.isArray(result.sendTo) ? result.sendTo : [];
      state.error = '';
      state.loadedAt = Date.now();
    } catch (error) {
      state.error = error?.status === 0 ? 'You are offline. Replies load from the server, so reconnect to see them.' : (error?.message || 'Replies could not be loaded');
    }
    state.loading = false;
    render();
  }

  async function loadHandled() {
    try {
      state.handled = (await api.get('/api/mail/replies?status=handled')).replies || [];
    } catch (error) {
      toast('error', error?.message || 'Handled replies could not be loaded');
    }
    render();
  }

  /** Loads the open replies when they have never been loaded, or the last try is more than a minute old. */
  function ensure() {
    if (api && !state.loading && Date.now() - state.loadedAt > STALE_MS) {
      state.loadedAt = Date.now();
      load();
    }
  }

  const today = () => dayKey(now());
  const isDue = (reply) => !reply.followUpOn || reply.followUpOn <= today();
  const find = (id) => state.replies?.find((reply) => reply.id === id) || null;

  /** Puts the server's copy of a reply in place; one that is no longer open leaves the desk. */
  function replace(updated) {
    if (!updated || !state.replies) return;
    state.replies = updated.status === 'open'
      ? state.replies.map((reply) => (reply.id === updated.id ? updated : reply))
      : state.replies.filter((reply) => reply.id !== updated.id);
    if (state.handled && updated.status === 'handled') state.handled = [updated, ...state.handled.filter((reply) => reply.id !== updated.id)];
    if (state.handled && updated.status === 'open') state.handled = state.handled.filter((reply) => reply.id !== updated.id);
    if (updated.status === 'open' && !state.replies.some((reply) => reply.id === updated.id)) state.replies = [...state.replies, updated];
  }

  async function act(id, work, done) {
    if (state.busy) return;
    state.busy = id;
    render();
    try {
      const result = await work();
      if (result?.reply) replace(result.reply);
      if (done) done(result);
    } catch (error) {
      if (error?.code === 'needs_changes' || error?.status === 422) state.problems[id] = error.problems || [error.message];
      else toast('error', error?.status === 0 ? 'You are offline. Reconnect and try again.' : (error?.message || 'That did not work. Try again.'));
    }
    state.busy = null;
    render();
  }

  const patch = (id, body) => api.patch(`/api/mail/replies/${encodeURIComponent(id)}`, body);
  // After a test answer the reply stays open with that text, ready to be really sent once sending is live.
  const answerFor = (reply) => (reply.id in state.drafts ? state.drafts[reply.id]
    : reply.answerStatus === 'dry_run' && reply.answerBody ? reply.answerBody : suggestedAnswer(reply.category, { leadName: reply.lead?.name || reply.fromName, myName: cloud?.firstName?.() || '', signed: Boolean(reply.mailbox?.signed) }));

  return {
    state,
    ensure,

    /** Open replies waiting today (snoozed ones count again from their date). Shown on the tab. */
    count: () => (state.replies || []).filter(isDue).length,

    view() {
      ensure();
      if (state.showHandled && !state.handled) loadHandled();
      const at = now();
      const open = (state.replies || []).filter(isDue).map((reply) => ({
        ...reply,
        waiting: waitingFor(reply.receivedAt, at),
        late: at.getTime() - Date.parse(reply.receivedAt) > 60 * 60_000,
        answer: answerFor(reply),
        date: state.dates[reply.id] || '',
        problems: state.problems[reply.id] || [],
      }));
      return {
        loaded: Boolean(state.replies), loading: state.loading, error: state.error, live: state.live, sendTo: state.sendTo, busy: state.busy,
        open, later: (state.replies || []).filter((reply) => !isDue(reply)).sort((a, b) => a.followUpOn.localeCompare(b.followUpOn)),
        showHandled: state.showHandled, handled: state.handled, lastWin: state.lastWin, today: today(),
      };
    },

    handleAction(action, el) {
      const id = el.dataset.id;
      switch (action) {
        case 'reply-refresh': state.error = ''; load(); return true;
        case 'reply-send': {
          const reply = find(id);
          if (!reply) return true;
          delete state.problems[id];
          act(id, () => api.post(`/api/mail/replies/${encodeURIComponent(id)}/answer`, { body: answerFor(reply) }), (result) => {
            delete state.drafts[id];
            toast('success', result.sent ? `Answer sent to ${reply.fromEmail}.` : 'Test mode: the answer was recorded, not sent. The reply stays open.');
          });
          return true;
        }
        case 'reply-meeting': {
          const reply = find(id);
          if (!reply) return true;
          act(id, () => patch(id, { status: 'handled', how: 'meeting' }), () => {
            state.lastWin = { contactId: reply.contactId, name: reply.lead?.name || reply.fromName || reply.fromEmail };
          });
          return true;
        }
        case 'reply-sort':
          act(id, () => patch(id, { status: 'handled', how: el.dataset.how }), () => toast('success', 'Lead updated and reply closed'));
          return true;
        case 'reply-done':
          act(id, () => patch(id, { status: 'handled', how: 'no_answer_needed' }), () => toast('info', 'Reply closed'));
          return true;
        case 'reply-snooze': {
          const date = state.dates[id];
          if (!date || date <= today()) {
            toast('error', 'Choose a day after today');
            return true;
          }
          act(id, () => patch(id, { followUpOn: date, category: 'not_now' }), () => toast('info', `It comes back on ${date}`));
          return true;
        }
        case 'reply-unsnooze': act(id, () => patch(id, { followUpOn: null })); return true;
        case 'reply-reopen': act(id, () => patch(id, { status: 'open' })); return true;
        case 'reply-optout': {
          const reply = find(id);
          if (!reply) return true;
          confirm({
            title: 'Never contact again?',
            message: `${reply.lead?.name || reply.fromEmail} will be marked do not contact, ${reply.fromEmail} goes on the never-contact list, and anything waiting to go to them is cancelled. This cannot be undone here.`,
            yes: 'Never contact again',
            onYes: () => act(id, () => api.post(`/api/mail/replies/${encodeURIComponent(id)}/opt-out`), () => toast('success', 'Done. They will not be contacted again.')),
          });
          return true;
        }
        case 'reply-lead': openLead(id); return true;
        case 'reply-create-deal': {
          const win = state.lastWin;
          state.lastWin = null;
          if (win) openDeal(win.contactId);
          return true;
        }
        case 'reply-dismiss-win': state.lastWin = null; render(); return true;
        case 'reply-toggle-handled':
          state.showHandled = !state.showHandled;
          if (state.showHandled) state.handled = null;
          render();
          return true;
        default: return false;
      }
    },

    handleInput(el) {
      if (el.hasAttribute('data-reply-answer')) {
        state.drafts[el.dataset.replyAnswer] = el.value;
        return true;
      }
      if (el.hasAttribute('data-reply-date')) {
        state.dates[el.dataset.replyDate] = el.value;
        return true;
      }
      return false;
    },

    handleChange(el) {
      if (el.hasAttribute('data-reply-date')) {
        state.dates[el.dataset.replyDate] = el.value;
        return true;
      }
      if (!el.hasAttribute('data-reply-category')) return false;
      const id = el.dataset.replyCategory;
      if (!REPLY_CATEGORIES.includes(el.value)) return true;
      // A new category brings a new suggested answer, unless the rep has already written their own.
      act(id, () => patch(id, { category: el.value }));
      return true;
    },
  };
}
