import { compactLeadFilter, normalizeLeadFilter } from './lead-filter.js';
import { applyBulk, leadFacets, leadRows, queryLeads } from './leads-local.js';
import { debounce } from './debounce.js';
import { plural } from './view-helpers.js';

const PAGE = 100;
const CONFIRM_ABOVE = 25;
export const LEAD_SORTS = ['name', 'company', 'created', 'lastTouch', 'nextDue', 'score', 'touches'];

/** Reads the Leads query (filter, sort, direction) out of the route, tolerating hand-edited links. */
export function leadQuery(params = {}) {
  let filter = {};
  try {
    filter = params.f ? JSON.parse(params.f) : {};
  } catch { /* an unreadable filter shows everything */ }
  return {
    filter: compactLeadFilter(filter),
    sort: LEAD_SORTS.includes(params.sort) ? params.sort : 'name',
    dir: params.dir === 'desc' ? 'desc' : 'asc',
  };
}

/** The link for a Leads query. The filter lives in the URL so a view can be bookmarked, shared and saved. */
export function leadHash({ filter = {}, sort = 'name', dir = 'asc' } = {}) {
  const params = new URLSearchParams();
  const compact = compactLeadFilter(filter);
  if (Object.keys(compact).length) params.set('f', JSON.stringify(compact));
  if (sort !== 'name') params.set('sort', sort);
  if (dir === 'desc') params.set('dir', 'desc');
  const query = params.toString();
  return query ? `#/outreach?${query}` : '#/outreach';
}

const toggled = (list, value) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);

/**
 * Controller for the Outreach area. In a cloud workspace the leads come from the server a page at a time
 * (server/leads.js); in the demo and local mode the same queries run over the local store (js/leads-local.js).
 */
export function createOutreach({ store, cloud = null, render, toast, confirm, navigate }) {
  const api = cloud?.api ?? null;
  const remote = Boolean(api);
  const userId = cloud?.state.me.user.id ?? null;
  const state = {
    key: null,
    loading: false,
    error: '',
    rows: [],
    total: 0,
    facets: null,
    limit: PAGE,
    selected: new Set(),
    allMatching: false,
    members: [],
    busy: false,
    indexing: false,
    tagQuery: '',
  };
  let current = leadQuery();
  let token = 0;
  let localRows = null;
  let localIds = [];
  let membersRequested = false;

  store.subscribe(() => {
    if (remote) return;
    localRows = null;
    state.key = null;
  });

  const encode = (filter) => encodeURIComponent(JSON.stringify(filter));

  function loadLocal(query) {
    localRows ??= leadRows(store.read('contacts'), store.read('activities'));
    const page = queryLeads(localRows, query.filter, { userId, sort: query.sort, dir: query.dir, limit: state.limit });
    state.rows = page.rows;
    state.total = page.total;
    localIds = page.ids;
    state.facets = leadFacets(localRows, query.filter, { userId });
    state.loading = false;
    state.error = '';
  }

  async function reindex() {
    state.indexing = true;
    render();
    let next = null;
    do {
      next = (await api.post('/api/leads/reindex', { next })).next;
    } while (next);
    state.indexing = false;
  }

  async function loadRemote(query) {
    const mine = ++token;
    state.loading = true;
    state.error = '';
    try {
      const path = `f=${encode(query.filter)}`;
      let [page, facets] = await Promise.all([
        api.get(`/api/leads?${path}&sort=${query.sort}&dir=${query.dir}&limit=${state.limit}`),
        api.get(`/api/leads/facets?${path}`),
      ]);
      if (mine !== token) return;
      if (page.needsIndex) {
        // First visit after the lead tables were added: build them once, then ask again.
        await reindex();
        if (mine !== token) return;
        [page, facets] = await Promise.all([
          api.get(`/api/leads?${path}&sort=${query.sort}&dir=${query.dir}&limit=${state.limit}`),
          api.get(`/api/leads/facets?${path}`),
        ]);
        if (mine !== token) return;
      }
      state.rows = page.rows;
      state.total = page.total;
      state.facets = facets;
    } catch (error) {
      if (mine !== token) return;
      state.indexing = false;
      state.error = error?.status === 0 ? 'You are offline. Leads load from the server, so reconnect to see them.' : (error?.message || 'Leads could not be loaded');
    }
    state.loading = false;
    render();
  }

  function loadMembers() {
    if (!remote || membersRequested) return;
    membersRequested = true;
    api.get('/api/members').then((result) => {
      state.members = result.members || [];
      render();
    }, () => { membersRequested = false; });
  }

  function reload() {
    state.key = null;
    render();
  }

  function setQuery(patch) {
    state.selected = new Set();
    state.allMatching = false;
    state.limit = PAGE;
    navigate(leadHash({ ...current, ...patch }));
  }

  const setFilter = (patch) => setQuery({ filter: { ...current.filter, ...patch } });
  const search = debounce((value) => setFilter({ q: value }), 300);

  function selectionCount() {
    return state.allMatching ? state.total : state.selected.size;
  }

  async function runBulk(action, payload, done) {
    state.busy = true;
    render();
    try {
      let updated;
      if (remote) {
        const target = state.allMatching ? { filter: current.filter } : { ids: [...state.selected] };
        updated = (await api.post('/api/leads/bulk', { ...target, action, ...payload })).updated;
        await cloud.refresh();
      } else {
        const ids = state.allMatching ? localIds : [...state.selected];
        const values = payload.ownerIds ?? ['ownerId' in payload ? payload.ownerId : payload.value];
        updated = applyBulk(store, ids, action, values);
      }
      state.selected = new Set();
      state.allMatching = false;
      toast('success', `${done} ${plural(updated, 'lead')}`);
    } catch (error) {
      toast('error', error?.message || 'That change could not be saved');
    }
    state.busy = false;
    reload();
  }

  function bulk(action, payload, { done, question }) {
    const count = selectionCount();
    if (!count || state.busy) return;
    if (count <= CONFIRM_ABOVE) {
      runBulk(action, payload, done);
      return;
    }
    confirm({
      title: `${question} ${plural(count, 'lead')}?`,
      message: state.allMatching
        ? `This changes every lead that matches the current filters (${count.toLocaleString()}), not only the ones on screen.`
        : `This changes the ${count.toLocaleString()} leads you selected.`,
      yes: 'Apply',
      tone: 'info',
      onYes: () => runBulk(action, payload, done),
    });
  }

  return {
    state,

    /** Everything the Leads view needs to draw; starts a load when the route's query has changed. */
    view(route) {
      current = leadQuery(route.params);
      const key = `${JSON.stringify(current)}|${state.limit}`;
      if (key !== state.key) {
        state.key = key;
        if (remote) loadRemote(current);
        else loadLocal(current);
      }
      loadMembers();
      return {
        ...state,
        ...current,
        filter: normalizeLeadFilter(current.filter),
        activeFilter: current.filter,
        remote,
        userId,
        selectionCount: selectionCount(),
        hasMore: state.rows.length < state.total,
      };
    },

    handleAction(action, el) {
      const filter = normalizeLeadFilter(current.filter);
      const value = el.dataset.id;
      switch (action) {
        case 'lead-toggle-tag': setFilter({ tagsAll: toggled(filter.tagsAll, value), tagsNone: filter.tagsNone.filter((id) => id !== value) }); return true;
        case 'lead-exclude-tag': setFilter({ tagsNone: toggled(filter.tagsNone, value), tagsAll: filter.tagsAll.filter((id) => id !== value) }); return true;
        case 'lead-toggle-owner': setFilter({ owners: toggled(filter.owners, value) }); return true;
        case 'lead-toggle-status': setFilter({ leadStatus: toggled(filter.leadStatus, value) }); return true;
        case 'lead-toggle-has': setFilter({ has: toggled(filter.has, value) }); return true;
        case 'lead-toggle-touched': setFilter({ touched: filter.touched === value ? '' : value }); return true;
        case 'lead-toggle-dnc': setFilter({ dnc: filter.dnc === value ? '' : value }); return true;
        case 'lead-remove-filter': {
          const field = el.dataset.field;
          const next = Array.isArray(filter[field]) ? filter[field].filter((item) => item !== value) : '';
          setFilter({ [field]: field === 'scoreMin' ? null : next });
          return true;
        }
        case 'lead-clear-filters': setQuery({ filter: {} }); return true;
        case 'lead-sort': {
          const sort = el.dataset.sort;
          setQuery({ sort, dir: current.sort === sort && current.dir === 'asc' ? 'desc' : 'asc' });
          return true;
        }
        case 'lead-more': state.limit += PAGE; render(); return true;
        case 'lead-refresh': reload(); return true;
        case 'lead-select-page': {
          const every = state.rows.length > 0 && state.rows.every((row) => state.selected.has(row.id));
          state.selected = every ? new Set() : new Set(state.rows.map((row) => row.id));
          state.allMatching = false;
          render();
          return true;
        }
        case 'lead-select-matching': state.allMatching = true; render(); return true;
        case 'lead-clear-selection': state.selected = new Set(); state.allMatching = false; render(); return true;
        case 'lead-bulk-dnc': bulk('setDoNotContact', { value: true }, { done: 'Marked do not contact:', question: 'Mark do not contact for' }); return true;
        default: return false;
      }
    },

    handleInput(el) {
      if (el.hasAttribute('data-lead-search')) {
        search(el.value);
        return true;
      }
      if (el.hasAttribute('data-lead-tag-search')) {
        state.tagQuery = el.value;
        render();
        return true;
      }
      return false;
    },

    handleChange(el) {
      if (el.dataset.leadSelect) {
        if (el.checked) state.selected.add(el.dataset.leadSelect);
        else state.selected.delete(el.dataset.leadSelect);
        state.allMatching = false;
        render();
        return true;
      }
      const action = el.dataset.leadBulk;
      if (!action || !el.value) return false;
      const value = el.value;
      el.value = '';
      if (action === 'assign') {
        if (value === 'split') bulk('assign', { ownerIds: state.members.map((member) => member.userId) }, { done: 'Shared out', question: 'Share out' });
        else bulk('assign', { ownerId: value === 'none' ? null : value }, { done: value === 'none' ? 'Unassigned' : 'Assigned', question: value === 'none' ? 'Unassign' : 'Assign' });
      } else if (action === 'addTag') bulk('addTag', { value }, { done: 'Tagged', question: 'Tag' });
      else if (action === 'removeTag') bulk('removeTag', { value }, { done: 'Removed the tag from', question: 'Remove the tag from' });
      else if (action === 'setLeadStatus') bulk('setLeadStatus', { value }, { done: 'Updated', question: 'Change the status of' });
      return true;
    },
  };
}
