import { compactLeadFilter, normalizeLeadFilter } from './lead-filter.js';
import { applyBulk, leadFacets, leadRows, queryLeads, withExtras } from './leads-local.js';
import { GRID_MIN_WIDTH, cleanColumns, needsExtras, readLeadsView, shownColumns, writeLeadsView } from './lead-columns.js';
import { debounce } from './debounce.js';
import { validateList, validateSegment } from './validation.js';
import { createLeadImport } from './outreach-import.js';
import { createCampaigns } from './outreach-campaigns.js';
import { createReplies } from './outreach-replies.js';
import { enrolment } from './campaigns.js';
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
    // Opened from a campaign: show its step, due date and owner for this visit, without changing the saved columns.
    show: params.show === 'campaign' ? 'campaign' : '',
  };
}

/** The columns a campaign visit adds to the person's own choice. */
export const CAMPAIGN_VISIT_COLUMNS = ['campaignStep', 'nextDue', 'owner'];

/** The link for a Leads query. The filter lives in the URL so a view can be bookmarked, shared and saved. */
export function leadHash({ filter = {}, sort = 'name', dir = 'asc', show = '' } = {}) {
  const params = new URLSearchParams();
  const compact = compactLeadFilter(filter);
  if (Object.keys(compact).length) params.set('f', JSON.stringify(compact));
  if (sort !== 'name') params.set('sort', sort);
  if (dir === 'desc') params.set('dir', 'desc');
  if (show === 'campaign') params.set('show', 'campaign');
  const query = params.toString();
  return query ? `#/outreach?${query}` : '#/outreach';
}

const toggled = (list, value) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);

/**
 * Controller for the Outreach area. In a cloud workspace the leads come from the server a page at a time
 * (server/leads.js); in the demo and local mode the same queries run over the local store (js/leads-local.js).
 */
export function createOutreach({ store, cloud = null, render, toast, confirm, navigate, now, openDeal, storage = null, viewportWidth = () => (typeof window === 'undefined' ? 1280 : window.innerWidth) }) {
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
    naming: null,
    nameDraft: '',
    nameError: '',
    // Grid layout, remembered per device: grid or list, the chosen columns, and whether the filter panel is open.
    layout: readLeadsView(storage),
    pickerOpen: false,
    editing: null,
    loadingMore: false,
  };
  let current = leadQuery();
  let token = 0;
  let localRows = null;
  let localIds = [];
  // The filter the counts in state.facets were fetched for (remote only); null when they must be fetched again.
  let facetsPath = null;
  let membersRequested = false;
  let pendingBulk = null;
  const importer = createLeadImport({ store, cloud, render, toast, confirm, navigate, leadHash, now });
  const campaigns = createCampaigns({ store, cloud, render, toast, confirm, navigate, leadHash, now, openDeal, team: () => state.members });
  const replies = createReplies({ cloud, render, toast, confirm, openDeal, openLead: (id) => openLead(id), now });
  const TABS = remote ? ['leads', 'queue', 'replies', 'campaigns', 'import'] : ['leads', 'queue', 'campaigns', 'import'];

  store.subscribe(() => {
    if (remote) return;
    localRows = null;
    state.key = null;
  });

  const encode = (filter) => encodeURIComponent(JSON.stringify(filter));

  /** Grid when chosen and the screen is wide enough; a phone always gets the list. */
  const gridMode = () => state.layout.mode === 'grid' && viewportWidth() >= GRID_MIN_WIDTH;
  const chosenForVisit = () => (current?.show === 'campaign' ? [...state.layout.columns, ...CAMPAIGN_VISIT_COLUMNS] : state.layout.columns);
  const columns = () => (gridMode() ? shownColumns(chosenForVisit(), { remote }) : []);
  const wantExtras = () => needsExtras(columns());

  function saveLayout(patch) {
    state.layout = { ...state.layout, ...patch };
    writeLeadsView(storage, state.layout);
  }

  function loadLocal(query) {
    localRows ??= leadRows(store.read('contacts'), store.read('activities'));
    const page = queryLeads(localRows, query.filter, { userId, sort: query.sort, dir: query.dir, limit: state.limit });
    state.rows = wantExtras() ? withExtras(page.rows, (collection, id) => store.peek(collection, id)) : page.rows;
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
      const list = () => api.get(`/api/leads?${path}&sort=${query.sort}&dir=${query.dir}&limit=${PAGE}${wantExtras() ? '&extras=1' : ''}`);
      // The filter counts depend on the filter only: changing the sort or the columns keeps them (each fetch reads every
      // matching lead on the server).
      const facetsFetch = facetsPath === path && state.facets ? Promise.resolve(state.facets) : api.get(`/api/leads/facets?${path}`);
      let [page, facets] = await Promise.all([list(), facetsFetch]);
      if (mine !== token) return;
      if (page.needsIndex) {
        // First visit after the lead tables were added: build them once, then ask again.
        await reindex();
        if (mine !== token) return;
        [page, facets] = await Promise.all([list(), api.get(`/api/leads/facets?${path}`)]);
        if (mine !== token) return;
      }
      state.rows = page.rows;
      state.total = page.total;
      state.facets = facets;
      facetsPath = path;
    } catch (error) {
      if (mine !== token) return;
      state.indexing = false;
      state.error = error?.status === 0 ? 'You are offline. Leads load from the server, so reconnect to see them.' : (error?.message || 'Leads could not be loaded');
    }
    state.loading = false;
    render();
  }

  /**
   * "Load more": the next 100 after the rows already shown, appended. (Asking again with a bigger limit stopped at the
   * server's cap of 200.) In local mode the whole list is in memory, so the page just grows.
   */
  async function loadMore() {
    if (!remote) {
      state.limit += PAGE;
      render();
      return;
    }
    if (state.loadingMore) return;
    const mine = token;
    const query = current;
    state.loadingMore = true;
    render();
    try {
      const page = await api.get(`/api/leads?f=${encode(query.filter)}&sort=${query.sort}&dir=${query.dir}&offset=${state.rows.length}&limit=${PAGE}&count=0${wantExtras() ? '&extras=1' : ''}`);
      if (mine === token) {
        const seen = new Set(state.rows.map((row) => row.id));
        state.rows = [...state.rows, ...page.rows.filter((row) => !seen.has(row.id))];
        state.total = page.total ?? state.total;
      }
    } catch (error) {
      toast('error', error?.message || 'More leads could not be loaded');
    }
    state.loadingMore = false;
    render();
  }

  /**
   * Saves a Status or Owner edited in a grid cell through the single-lead path of the bulk change, so the server's
   * rules apply unchanged (a member may take a lead, only an admin may give it to someone else). A refusal shows the
   * server's message and the cell keeps its old value.
   */
  function saveCell(id, column, value) {
    state.editing = null;
    const row = state.rows.find((item) => item.id === id);
    if (!row || row.doNotContact || state.busy) {
      render();
      return;
    }
    const owner = value === '' || value === 'none' ? null : value;
    if (column === 'status' ? row.leadStatus === value : (row.ownerId ?? null) === owner) {
      render();
      return;
    }
    const [action, payload] = column === 'status' ? ['setLeadStatus', { value }] : ['assign', { ownerId: owner }];
    runBulk(action, payload, column === 'status' ? 'Status changed:' : 'Owner changed:', {
      ids: [id],
      after: (ok) => {
        if (ok) Object.assign(row, column === 'status' ? { leadStatus: value } : { ownerId: owner });
        if (!remote) reload();
        else render();
      },
    });
  }

  /** Opens a lead's drawer. In a large workspace the lead may not be on this device yet, so fetch it first. */
  async function openLead(id) {
    try {
      if (remote) await cloud.ensureLead(id);
      navigate(`#/roster?contact=${id}`);
    } catch (error) {
      toast('error', error?.status === 0 ? 'Reconnect to open this lead.' : (error?.message || 'That lead could not be opened'));
    }
  }

  function loadMembers() {
    if (!remote || membersRequested) return;
    membersRequested = true;
    api.get('/api/members').then((result) => {
      state.members = result.members || [];
      render();
    }, () => {
      // Try again later rather than on every redraw.
      setTimeout(() => { membersRequested = false; }, 30_000);
    });
  }

  const sameQuery = (segment) => leadHash({ filter: segment.filter, sort: segment.sort, dir: segment.dir }) === leadHash({ ...current, show: '' });

  function saveName(value) {
    const name = String(value ?? '').trim();
    if (state.naming === 'segment') {
      const data = { name, filter: current.filter, sort: current.sort, dir: current.dir };
      const result = validateSegment(data);
      if (!result.ok) return fail(result.errors[0].message);
      if (store.read('segments').some((segment) => segment.name.trim().toLowerCase() === name.toLowerCase())) return fail('A saved view with that name already exists');
      store.create('segments', data);
      toast('success', `Saved view “${name}”`);
    } else if (state.naming === 'list') {
      const result = validateList({ name }, { lists: store.read('lists') });
      if (!result.ok) return fail(result.errors[0].message);
      const list = store.create('lists', { name, note: '' });
      const run = pendingBulk;
      pendingBulk = null;
      state.naming = null;
      state.nameError = '';
      if (run) run(list.id);
      else render();
      return true;
    }
    state.naming = null;
    state.nameError = '';
    render();
    return true;
  }

  function fail(message) {
    state.nameError = message;
    render();
    return false;
  }

  function reload() {
    facetsPath = null;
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

  /** `ids` limits the change to those leads (a cell edit) and leaves the selection alone; `after(ok)` replaces the reload. */
  async function runBulk(action, payload, done, { ids: only = null, after = null } = {}) {
    state.busy = true;
    render();
    let ok = false;
    try {
      let updated;
      if (remote) {
        const target = only ? { ids: only } : state.allMatching ? { filter: current.filter } : { ids: [...state.selected] };
        const { local: _, ...body } = payload;
        await cloud.refresh();
        updated = (await api.post('/api/leads/bulk', { ...target, action, ...body })).updated;
        await cloud.refresh();
      } else {
        const ids = only ?? (state.allMatching ? localIds : [...state.selected]);
        const values = payload.ownerIds ?? [payload.local ?? ('ownerId' in payload ? payload.ownerId : payload.value)];
        updated = applyBulk(store, ids, action, values);
      }
      if (!only) {
        state.selected = new Set();
        state.allMatching = false;
      }
      ok = true;
      toast('success', `${done} ${plural(updated, 'lead')}`);
    } catch (error) {
      toast('error', error?.message || 'That change could not be saved');
    }
    state.busy = false;
    if (after) after(ok);
    else reload();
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

    dueCount: () => campaigns.dueCount(),

    /** Alt+1…9 on the Queue picks the matching outcome button, so a touch can be logged without the mouse. */
    handleKey(event, route) {
      if (route.view !== 'outreach' || route.params.tab !== 'queue' || !event.altKey || event.ctrlKey || event.metaKey) return false;
      const digit = /^Digit([1-9])$/.exec(event.code || '')?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : null);
      if (!digit) return false;
      const button = document.querySelectorAll('[data-view="outreach"] [data-action="queue-log"]')[Number(digit) - 1];
      if (!button) return false;
      campaigns.handleAction('queue-log', button);
      return true;
    },

    /** The people leads can be assigned to. Empty outside a cloud workspace. */
    team() {
      loadMembers();
      return state.members;
    },

    /** Everything the Leads view needs to draw; starts a load when the route's query has changed. */
    view(route) {
      current = leadQuery(route.params);
      const tab = TABS.includes(route.params.tab) ? route.params.tab : 'leads';
      if (remote && tab !== 'replies') replies.ensure();
      const shared = { tab, remote, members: state.members, dueCount: campaigns.dueCount(), replyCount: replies.count() };
      if (tab === 'replies') return { ...shared, replies: replies.view(), replyCount: replies.count() };
      if (tab === 'import') return { ...shared, import: importer.view() };
      if (tab === 'queue') return { ...shared, queue: campaigns.queueView() };
      if (tab === 'campaigns') return { ...shared, campaigns: campaigns.campaignsView(route) };
      // Remote pages are appended by loadMore, so the key leaves out the page size; extras are asked for only when a
      // shown column needs them, so turning such a column on loads again.
      const key = `${JSON.stringify(current)}|${remote ? '' : state.limit}|${wantExtras() ? 'x' : ''}`;
      if (key !== state.key) {
        state.key = key;
        if (remote) loadRemote(current);
        else loadLocal(current);
      }
      loadMembers();
      const grid = gridMode();
      const activeCount = Object.entries(current.filter).filter(([field]) => field !== 'q')
        .reduce((sum, [, value]) => sum + (Array.isArray(value) ? value.length : 1), 0);
      return {
        ...shared,
        mode: grid ? 'grid' : 'list',
        chosenMode: state.layout.mode,
        narrow: viewportWidth() < GRID_MIN_WIDTH,
        columns: columns(),
        chosenColumns: state.layout.columns,
        filtersOpen: !grid || state.layout.filtersOpen,
        activeCount,
        campaignList: store.read('campaigns').filter((campaign) => campaign.status !== 'done'),
        ...state,
        ...current,
        filter: normalizeLeadFilter(current.filter),
        activeFilter: current.filter,
        remote,
        userId,
        selectionCount: selectionCount(),
        hasMore: state.rows.length < state.total,
        segments: store.read('segments'),
        lists: store.read('lists'),
        activeSegmentId: store.read('segments').find(sameQuery)?.id ?? null,
      };
    },

    handleAction(action, el) {
      if (importer.handleAction(action, el)) return true;
      if (campaigns.handleAction(action, el)) return true;
      if (replies.handleAction(action, el)) return true;
      if (action === 'lead-tab') {
        navigate(el.dataset.id === 'leads' || !TABS.includes(el.dataset.id) ? leadHash(current) : `#/outreach?tab=${el.dataset.id}`);
        return true;
      }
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
        case 'lead-open': openLead(value); return true;
        case 'lead-toggle-list': setFilter({ lists: toggled(filter.lists, value) }); return true;
        case 'lead-open-segment': {
          const segment = store.peek('segments', value);
          if (segment) setQuery({ filter: segment.filter, sort: segment.sort || 'name', dir: segment.dir || 'asc' });
          return true;
        }
        case 'lead-save-segment': state.naming = 'segment'; state.nameDraft = ''; state.nameError = ''; render(); return true;
        case 'lead-name-cancel': state.naming = null; state.nameError = ''; pendingBulk = null; render(); return true;
        case 'lead-name-save': saveName(state.nameDraft); return true;
        case 'lead-delete-segment': {
          const segment = store.peek('segments', value);
          if (!segment) return true;
          confirm({
            title: 'Delete saved view?',
            message: `Delete “${segment.name}”? The leads themselves are not touched.`,
            yes: 'Delete',
            onYes: () => { store.delete('segments', value); toast('success', 'Saved view deleted'); },
          });
          return true;
        }
        case 'lead-sort': {
          const sort = el.dataset.sort;
          setQuery({ sort, dir: current.sort === sort && current.dir === 'asc' ? 'desc' : 'asc' });
          return true;
        }
        case 'lead-more': loadMore(); return true;
        case 'lead-view-mode': saveLayout({ mode: value === 'list' ? 'list' : 'grid' }); state.editing = null; render(); return true;
        case 'lead-toggle-filters': saveLayout({ filtersOpen: !state.layout.filtersOpen }); render(); return true;
        case 'lead-columns': state.pickerOpen = !state.pickerOpen; render(); return true;
        case 'lead-columns-reset': saveLayout({ columns: cleanColumns(undefined) }); render(); return true;
        case 'lead-cell-edit': {
          const row = state.rows.find((item) => item.id === value);
          if (row && !row.doNotContact && !state.busy) state.editing = { id: value, column: el.dataset.column };
          render();
          return true;
        }
        case 'lead-cell-cancel': state.editing = null; render(); return true;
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
      if (importer.handleInput(el)) return true;
      if (campaigns.handleInput(el)) return true;
      if (replies.handleInput(el)) return true;
      if (el.hasAttribute('data-lead-search')) {
        search(el.value);
        return true;
      }
      if (el.hasAttribute('data-lead-name')) {
        state.nameDraft = el.value;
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
      if (el.dataset.field === 'suppression') {
        const entries = [...new Set(el.value.split(/[\n,;]/).map((line) => line.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
        store.updateSettings({ suppression: entries });
        toast('success', entries.length ? `Never-contact list saved (${entries.length})` : 'Never-contact list cleared');
        return true;
      }
      if (importer.handleChange(el)) return true;
      if (campaigns.handleChange(el)) return true;
      if (replies.handleChange(el)) return true;
      if (el.hasAttribute('data-lead-cell')) {
        saveCell(el.dataset.id, el.dataset.leadCell, el.value);
        return true;
      }
      if (el.hasAttribute('data-lead-column')) {
        const id = el.dataset.leadColumn;
        const chosen = cleanColumns(state.layout.columns);
        saveLayout({ columns: el.checked ? [...chosen, id] : chosen.filter((item) => item !== id) });
        render();
        return true;
      }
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
      else if (action === 'addList') {
        const add = (listId) => bulk('addList', { value: listId }, { done: 'Added to the list:', question: 'Add to the list' });
        if (value === 'new') {
          pendingBulk = add;
          state.nameDraft = '';
          state.naming = 'list';
          state.nameError = '';
          render();
        } else add(value);
      } else if (action === 'removeList') bulk('removeList', { value }, { done: 'Removed from the list:', question: 'Remove from the list' });
      else if (action === 'enroll') {
        const campaign = store.peek('campaigns', value);
        if (campaign) {
          const entry = enrolment(campaign, now(), (campaign.wave || 0) + 1);
          bulk('enroll', { value, entry, local: { campaignId: value, entry } }, { done: `Added to ${campaign.name}:`, question: `Add to ${campaign.name}` });
        }
      } else if (action === 'removeTag') bulk('removeTag', { value }, { done: 'Removed the tag from', question: 'Remove the tag from' });
      else if (action === 'setLeadStatus') bulk('setLeadStatus', { value }, { done: 'Updated', question: 'Change the status of' });
      return true;
    },
  };
}
