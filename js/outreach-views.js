import { esc, icon } from './markup.js';
import { avatar, emptyState, plural } from './view-helpers.js';
import { formatRelativeTime } from './format.js';
import { LEAD_STATUSES, LEAD_STATUS_LABELS } from './lead-filter.js';
import { IMPORT_TARGETS } from './lead-import.js';
import { renderCampaigns, renderQueue } from './campaign-views.js';
import { renderReplies } from './reply-views.js';
import { PICKABLE, cellText, textCell } from './lead-columns.js';

const TAG_LIMIT = 40;
const number = (value) => Number(value || 0).toLocaleString();

function facetButton({ action, id, label, count, on, tone = '' }) {
  return `<button type="button" class="facet" data-action="${action}" data-id="${esc(id)}" aria-pressed="${on ? 'true' : 'false'}" ${tone ? `style="--tone:${esc(tone)}"` : ''}>
    <span class="facet-label">${tone ? '<i class="facet-dot"></i>' : ''}${esc(label)}</span><span class="facet-count">${number(count)}</span>
  </button>`;
}

function facetGroup(title, body) {
  return body ? `<section class="facet-group"><h3>${esc(title)}</h3>${body}</section>` : '';
}

/** Members and tags by id, built once per render instead of a search per row. */
function lookups(view, tags) {
  const members = new Map(view.members.map((member) => [member.userId, member]));
  return { members, tagMap: new Map(tags.map((tag) => [tag.id, tag])) };
}

function ownerName(view, id, members = null) {
  if (!id) return 'Unassigned';
  const member = members ? members.get(id) : view.members.find((item) => item.userId === id);
  return member ? (member.name || member.email) : 'Former member';
}

function rail(view, tags) {
  const { filter } = view;
  const facets = view.facets || { tags: {}, owners: {}, leadStatus: {}, has: {}, neverTouched: 0, doNotContact: 0, total: 0 };
  const quick = [
    facetButton({ action: 'lead-toggle-touched', id: 'never', label: 'Never contacted', count: facets.neverTouched, on: filter.touched === 'never' }),
    facetButton({ action: 'lead-toggle-has', id: 'email', label: 'Has email', count: facets.has.email, on: filter.has.includes('email') }),
    facetButton({ action: 'lead-toggle-has', id: 'phone', label: 'Has phone', count: facets.has.phone, on: filter.has.includes('phone') }),
    facetButton({ action: 'lead-toggle-has', id: 'linkedin', label: 'Has LinkedIn', count: facets.has.linkedin, on: filter.has.includes('linkedin') }),
    facetButton({ action: 'lead-toggle-dnc', id: 'exclude', label: 'Hide do not contact', count: facets.total - facets.doNotContact, on: filter.dnc === 'exclude' }),
  ].join('');

  const owners = view.remote ? [
    facetButton({ action: 'lead-toggle-owner', id: 'me', label: 'Mine', count: facets.owners[view.userId] || 0, on: filter.owners.includes('me') }),
    facetButton({ action: 'lead-toggle-owner', id: 'none', label: 'Unassigned', count: facets.owners.none || 0, on: filter.owners.includes('none') }),
    ...view.members.filter((member) => member.userId !== view.userId).map((member) => facetButton({
      action: 'lead-toggle-owner', id: member.userId, label: member.name || member.email, count: facets.owners[member.userId] || 0, on: filter.owners.includes(member.userId),
    })),
  ].join('') : '';

  const statuses = LEAD_STATUSES.map((status) => facetButton({
    action: 'lead-toggle-status', id: status, label: LEAD_STATUS_LABELS[status], count: facets.leadStatus[status] || 0, on: filter.leadStatus.includes(status),
  })).join('');

  const needle = view.tagQuery.trim().toLowerCase();
  const chosen = new Set([...filter.tagsAll, ...filter.tagsNone]);
  const ranked = tags
    .filter((tag) => chosen.has(tag.id) || !needle || tag.name.toLowerCase().includes(needle))
    .map((tag) => ({ tag, count: facets.tags[tag.id] || 0 }))
    .sort((a, b) => Number(chosen.has(b.tag.id)) - Number(chosen.has(a.tag.id)) || b.count - a.count || a.tag.name.localeCompare(b.tag.name));
  const shown = ranked.slice(0, TAG_LIMIT);
  const tagList = shown.map(({ tag, count }) => {
    const excluded = filter.tagsNone.includes(tag.id);
    return `<div class="facet-row" ${excluded ? 'data-excluded="true"' : ''}>
      ${facetButton({ action: 'lead-toggle-tag', id: tag.id, label: tag.name, count, on: filter.tagsAll.includes(tag.id), tone: tag.color || '#6366f1' })}
      <button type="button" class="facet-not" data-action="lead-exclude-tag" data-id="${esc(tag.id)}" aria-pressed="${excluded ? 'true' : 'false'}" aria-label="Leave out ${esc(tag.name)}" title="Leave out leads tagged ${esc(tag.name)}">${icon('close', 12)}</button>
    </div>`;
  }).join('');
  const tagBlock = tags.length ? `
    ${tags.length > 8 ? `<label class="search-box facet-search">${icon('search', 14)}<input type="search" data-lead-tag-search placeholder="Find a tag" value="${esc(view.tagQuery)}" aria-label="Find a tag"></label>` : ''}
    ${tagList || '<p class="muted facet-empty">No tags match.</p>'}
    ${ranked.length > shown.length ? `<p class="muted facet-empty">${ranked.length - shown.length} more. Search to find them.</p>` : ''}` : '';

  return `<aside class="lead-rail glass" aria-label="Filter leads">
    ${facetGroup('Quick filters', quick)}
    ${facetGroup('Owner', owners)}
    ${facetGroup('Lead status', statuses)}
    ${facetGroup('Lists', view.lists.map((list) => facetButton({ action: 'lead-toggle-list', id: list.id, label: list.name, count: facets.lists?.[list.id] || 0, on: filter.lists.includes(list.id) })).join(''))}
    ${facetGroup('Tags', tagBlock)}
  </aside>`;
}

function chips(view, tags) {
  const { filter } = view;
  const tagName = (id) => tags.find((tag) => tag.id === id)?.name || 'Deleted tag';
  const chip = (label, field, value = '') => `<span class="chip" data-filter-chip>${esc(label)}<button type="button" data-action="lead-remove-filter" data-field="${field}" data-id="${esc(value)}" aria-label="Remove filter: ${esc(label)}">${icon('close', 12)}</button></span>`;
  const items = [
    filter.q ? chip(`“${filter.q}”`, 'q') : '',
    ...filter.tagsAll.map((id) => chip(tagName(id), 'tagsAll', id)),
    ...filter.tagsAny.map((id) => chip(`Any of: ${tagName(id)}`, 'tagsAny', id)),
    ...filter.tagsNone.map((id) => chip(`Not ${tagName(id)}`, 'tagsNone', id)),
    ...filter.owners.map((id) => chip(id === 'me' ? 'Mine' : ownerName(view, id === 'none' ? null : id), 'owners', id)),
    ...filter.leadStatus.map((status) => chip(LEAD_STATUS_LABELS[status], 'leadStatus', status)),
    ...filter.lists.map((id) => chip(`List: ${view.lists.find((list) => list.id === id)?.name || 'Deleted list'}`, 'lists', id)),
    ...filter.has.map((field) => chip(`Has ${field === 'linkedin' ? 'LinkedIn' : field}`, 'has', field)),
    filter.touched === 'never' ? chip('Never contacted', 'touched') : '',
    filter.touched === 'yes' ? chip('Contacted', 'touched') : '',
    filter.dnc === 'exclude' ? chip('Hiding do not contact', 'dnc') : '',
    filter.dnc === 'only' ? chip('Do not contact only', 'dnc') : '',
    filter.source ? chip(`Source: ${filter.source}`, 'source') : '',
    filter.importBatch ? chip('One import', 'importBatch') : '',
    filter.campaign ? chip('In one campaign', 'campaign') : '',
    filter.notCampaign ? chip('Not in one campaign', 'notCampaign') : '',
    filter.scoreMin != null ? chip(`Score ${filter.scoreMin}+`, 'scoreMin') : '',
  ].filter(Boolean);
  if (!items.length) return '';
  const canSave = !view.activeSegmentId && view.naming !== 'segment';
  return `<div class="filter-chips">${items.join('')}<button type="button" class="link-btn" data-action="lead-clear-filters">Clear all</button>${canSave ? '<button type="button" class="link-btn" data-action="lead-save-segment">Save this view</button>' : ''}</div>`;
}

function naming(view) {
  if (!view.naming) return '';
  const forList = view.naming === 'list';
  return `<div class="lead-naming glass" data-lead-naming>
    <label><span>${forList ? 'Name the new list' : 'Name this view'}</span>
      <input data-lead-name data-field="leadName" value="${esc(view.nameDraft)}" maxlength="${forList ? 80 : 60}" placeholder="${forList ? 'e.g. Wave 1: Texas dentists' : 'e.g. TX home services, never contacted'}" autocomplete="off"></label>
    <button type="button" class="btn primary sm" data-action="lead-name-save">${forList ? 'Create and add' : 'Save view'}</button>
    <button type="button" class="btn ghost sm" data-action="lead-name-cancel">Cancel</button>
    ${view.nameError ? `<p class="field-error" role="alert">${esc(view.nameError)}</p>` : ''}
  </div>`;
}

function segments(view) {
  if (!view.segments.length) return '';
  return `<div class="segment-bar" aria-label="Saved views">
    <span class="muted">Saved views</span>
    ${view.segments.map((segment) => `<span class="segment" ${segment.id === view.activeSegmentId ? 'data-active="true"' : ''}>
      <button type="button" data-action="lead-open-segment" data-id="${esc(segment.id)}" aria-pressed="${segment.id === view.activeSegmentId ? 'true' : 'false'}">${esc(segment.name)}</button>
      <button type="button" class="segment-x" data-action="lead-delete-segment" data-id="${esc(segment.id)}" aria-label="Delete saved view ${esc(segment.name)}">${icon('close', 11)}</button>
    </span>`).join('')}
  </div>`;
}

function bulkBar(view, tags) {
  if (!view.selectionCount) return '';
  const pageOnly = !view.allMatching && view.selected.size === view.rows.length && view.total > view.rows.length;
  const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
  const assign = view.remote ? `<select data-lead-bulk="assign" aria-label="Assign to" ${view.busy ? 'disabled' : ''}>
      <option value="">Assign to…</option>
      ${view.members.map((member) => option(member.userId, member.name || member.email)).join('')}
      ${view.members.length > 1 ? option('split', `Share evenly between all ${view.members.length}`) : ''}
      ${option('none', 'Nobody (unassign)')}
    </select>` : '';
  return `<div class="bulk-bar glass" role="region" aria-label="Bulk actions">
    <strong data-selection-count>${number(view.selectionCount)} selected</strong>
    ${pageOnly ? `<button type="button" class="link-btn" data-action="lead-select-matching">Select all ${number(view.total)} that match</button>` : ''}
    ${view.allMatching ? '<span class="muted">Every lead that matches the filters</span>' : ''}
    <span class="bulk-actions">
      ${assign}
      <select data-lead-bulk="addTag" aria-label="Add a tag" ${view.busy ? 'disabled' : ''}><option value="">Add tag…</option>${tags.map((tag) => option(tag.id, tag.name)).join('')}</select>
      <select data-lead-bulk="removeTag" aria-label="Remove a tag" ${view.busy ? 'disabled' : ''}><option value="">Remove tag…</option>${tags.map((tag) => option(tag.id, tag.name)).join('')}</select>
      <select data-lead-bulk="addList" aria-label="Add to a list" ${view.busy ? 'disabled' : ''}><option value="">Add to list…</option>${view.lists.map((list) => option(list.id, list.name)).join('')}<option value="new">New list…</option></select>
      ${view.lists.length ? `<select data-lead-bulk="removeList" aria-label="Remove from a list" ${view.busy ? 'disabled' : ''}><option value="">Remove from list…</option>${view.lists.map((list) => option(list.id, list.name)).join('')}</select>` : ''}
      ${view.campaignList.length ? `<select data-lead-bulk="enroll" aria-label="Add to a campaign" ${view.busy ? 'disabled' : ''}><option value="">Add to campaign…</option>${view.campaignList.map((campaign) => option(campaign.id, campaign.name)).join('')}</select>` : ''}
      <select data-lead-bulk="setLeadStatus" aria-label="Set lead status" ${view.busy ? 'disabled' : ''}><option value="">Set status…</option>${LEAD_STATUSES.map((status) => option(status, LEAD_STATUS_LABELS[status])).join('')}</select>
      <button type="button" class="btn ghost sm" data-action="lead-bulk-dnc" ${view.busy ? 'disabled' : ''}>Do not contact</button>
      <button type="button" class="btn ghost sm" data-action="lead-clear-selection">Clear</button>
    </span>
  </div>`;
}

function sortHead(view, id, label, className = '') {
  const active = view.sort === id;
  return `<th scope="col" class="${className}" aria-sort="${active ? (view.dir === 'desc' ? 'descending' : 'ascending') : 'none'}">
    <button type="button" class="sort-btn" data-action="lead-sort" data-sort="${id}">${esc(label)}${active ? `<span class="sort-arrow">${view.dir === 'desc' ? '↓' : '↑'}</span>` : ''}</button>
  </th>`;
}

function row(lead, view, maps, now) {
  const checked = view.allMatching || view.selected.has(lead.id);
  const tagObjects = lead.tags.map((id) => maps.tagMap.get(id)).filter(Boolean);
  const shown = tagObjects.slice(0, 3);
  const extra = tagObjects.length - shown.length;
  const reach = [lead.email ? icon('email', 13) : '', lead.phone ? icon('call', 13) : '', lead.linkedin ? icon('link', 13) : ''].join('');
  return `<tr data-lead-id="${esc(lead.id)}" ${checked ? 'data-selected="true"' : ''} ${lead.doNotContact ? 'data-dnc="true"' : ''}>
    <td class="col-check"><input type="checkbox" data-lead-select="${esc(lead.id)}" ${checked ? 'checked' : ''} aria-label="Select ${esc(lead.name)}"></td>
    <td class="col-name">
      <button type="button" class="lead-name" data-action="lead-open" data-id="${esc(lead.id)}">${avatar(lead.name, 'sm')}<span><strong>${esc(lead.name)}</strong><small>${esc(lead.title || lead.email || '')}</small></span></button>
    </td>
    <td class="col-company">${esc(lead.company)}</td>
    <td class="col-tags"><div class="tags">${shown.map((tag) => `<span class="tag" data-tag style="--tag:${esc(tag.color || '#6366f1')}">${esc(tag.name)}</span>`).join('')}${extra > 0 ? `<span class="tag more">+${extra}</span>` : ''}</div></td>
    ${view.remote ? `<td class="col-owner">${lead.ownerId ? esc(ownerName(view, lead.ownerId, maps.members)) : '<span class="muted">Unassigned</span>'}</td>` : ''}
    <td class="col-status"><span class="lead-status" data-lead-status="${esc(lead.leadStatus)}">${esc(LEAD_STATUS_LABELS[lead.leadStatus] || lead.leadStatus)}</span>${lead.doNotContact ? '<span class="lead-status" data-lead-status="dnc">Do not contact</span>' : ''}</td>
    <td class="col-touch">${lead.lastTouchAt ? `${esc(formatRelativeTime(lead.lastTouchAt, now))}<small>${plural(lead.touchCount, 'touch', 'touches')}</small>` : '<span class="muted">Never</span>'}</td>
    <td class="col-reach">${reach}</td>
  </tr>`;
}

/* ───────────── Grid ───────────── */

const statusPill = (lead) => `<span class="lead-status" data-lead-status="${esc(lead.leadStatus)}">${esc(LEAD_STATUS_LABELS[lead.leadStatus] || lead.leadStatus)}</span>`;

/** Status or Owner: text that turns into a dropdown when clicked. Only the cell being edited draws a <select>. */
function editableCell(column, lead, view, ctx) {
  const editing = view.editing && view.editing.id === lead.id && view.editing.column === column.id;
  if (column.id === 'status') {
    if (lead.doNotContact) return `${statusPill(lead)}<span class="lead-status" data-lead-status="dnc">Do not contact</span>`;
    if (editing) {
      return `<select data-lead-cell="status" data-id="${esc(lead.id)}" aria-label="Status of ${esc(lead.name)}">${LEAD_STATUSES.map((status) => `<option value="${status}" ${status === lead.leadStatus ? 'selected' : ''}>${esc(LEAD_STATUS_LABELS[status])}</option>`).join('')}</select>`;
    }
    return `<button type="button" class="cell-edit" data-action="lead-cell-edit" data-column="status" data-id="${esc(lead.id)}" title="Change status" ${view.busy ? 'disabled' : ''}>${statusPill(lead)}</button>`;
  }
  const name = cellText(column, lead, ctx);
  if (lead.doNotContact) return lead.ownerId ? `<span title="${esc(name)}">${esc(name)}</span>` : '<span class="muted">Unassigned</span>';
  if (editing) {
    return `<select data-lead-cell="owner" data-id="${esc(lead.id)}" aria-label="Owner of ${esc(lead.name)}">
      <option value="none" ${lead.ownerId ? '' : 'selected'}>Unassigned</option>
      ${view.members.map((member) => `<option value="${esc(member.userId)}" ${member.userId === lead.ownerId ? 'selected' : ''}>${esc(member.name || member.email)}</option>`).join('')}
      ${lead.ownerId && !ctx.members.has(lead.ownerId) ? `<option value="${esc(lead.ownerId)}" selected>Former member</option>` : ''}
    </select>`;
  }
  return `<button type="button" class="cell-edit" data-action="lead-cell-edit" data-column="owner" data-id="${esc(lead.id)}" title="Change owner" ${view.busy ? 'disabled' : ''}>${lead.ownerId ? esc(name) : '<span class="muted">Unassigned</span>'}</button>`;
}

function gridCell(column, lead, view, ctx) {
  const frozen = column.frozen ? ' frozen' : '';
  if (column.id === 'select') {
    const checked = view.allMatching || view.selected.has(lead.id);
    return `<td class="col-check${frozen}"><input type="checkbox" data-lead-select="${esc(lead.id)}" ${checked ? 'checked' : ''} aria-label="Select ${esc(lead.name)}"></td>`;
  }
  if (column.id === 'lead') {
    return `<td class="col-name${frozen}"><button type="button" class="lead-name" data-action="lead-open" data-id="${esc(lead.id)}" title="${esc(lead.name)}"><strong>${esc(lead.name)}</strong></button></td>`;
  }
  if (column.id === 'status' || column.id === 'owner') return `<td class="${column.cls}">${editableCell(column, lead, view, ctx)}</td>`;
  return `<td class="${column.cls}">${textCell(column, lead, ctx)}</td>`;
}

function gridHead(column, view) {
  const frozen = column.frozen ? ' frozen' : '';
  if (column.id === 'select') {
    const pageSelected = view.allMatching || view.rows.every((lead) => view.selected.has(lead.id));
    return `<th scope="col" class="col-check${frozen}"><input type="checkbox" data-action="lead-select-page" ${pageSelected ? 'checked' : ''} aria-label="Select every lead shown"></th>`;
  }
  if (column.sort) return sortHead(view, column.sort, column.label, `${column.cls}${frozen}`);
  return `<th scope="col" class="${column.cls}${frozen}">${esc(column.label)}</th>`;
}

function grid(view, maps, now) {
  const ctx = { now, tagMap: maps.tagMap, members: maps.members, ownerName: (id) => ownerName(view, id, maps.members) };
  const width = view.columns.reduce((sum, column) => sum + column.width, 0);
  return `<div class="lead-table-wrap lead-grid-wrap glass" data-scroll-key="leads-grid" ${view.loading ? 'aria-busy="true"' : ''}>
    <table class="lead-table" data-density="grid" style="min-width:${width}px">
      <colgroup>${view.columns.map((column) => `<col data-col="${column.id}" style="width:${column.width}px">`).join('')}</colgroup>
      <thead><tr>${view.columns.map((column) => gridHead(column, view)).join('')}</tr></thead>
      <tbody>${view.rows.map((lead) => `<tr data-lead-id="${esc(lead.id)}" ${view.allMatching || view.selected.has(lead.id) ? 'data-selected="true"' : ''} ${lead.doNotContact ? 'data-dnc="true"' : ''}>${view.columns.map((column) => gridCell(column, lead, view, ctx)).join('')}</tr>`).join('')}</tbody>
    </table>
  </div>`;
}

function columnPicker(view) {
  if (!view.pickerOpen || view.mode !== 'grid') return '';
  const chosen = new Set(view.chosenColumns);
  return `<div class="column-picker glass" data-region="column-picker" role="group" aria-label="Columns to show">
    <p class="muted small">Always shown: Lead, Score, Company, Email, Status.</p>
    <div class="column-options">${PICKABLE.filter((column) => !column.remoteOnly || view.remote).map((column) => `<label><input type="checkbox" data-lead-column="${column.id}" ${chosen.has(column.id) ? 'checked' : ''}> ${esc(column.label)}</label>`).join('')}</div>
    <div class="column-picker-actions"><button type="button" class="link-btn" data-action="lead-columns-reset">Back to the default columns</button><button type="button" class="btn ghost sm" data-action="lead-columns">Done</button></div>
  </div>`;
}

function toolbarButtons(view) {
  const isGrid = view.mode === 'grid';
  return `<div class="lead-tools">
    ${isGrid ? `<button type="button" class="btn ghost sm" data-action="lead-toggle-filters" aria-expanded="${view.filtersOpen ? 'true' : 'false'}">${icon('filter', 14)}Filters${view.activeCount ? ` <span class="count" data-filter-count>${number(view.activeCount)}</span>` : ''}</button>
      <button type="button" class="btn ghost sm" data-action="lead-columns" aria-expanded="${view.pickerOpen ? 'true' : 'false'}">Columns</button>` : ''}
    ${view.narrow ? '' : `<div class="segmented view-toggle" role="group" aria-label="Show leads as">
      <button type="button" data-action="lead-view-mode" data-id="grid" aria-pressed="${isGrid ? 'true' : 'false'}">Grid</button>
      <button type="button" data-action="lead-view-mode" data-id="list" aria-pressed="${isGrid ? 'false' : 'true'}">List</button>
    </div>`}
  </div>`;
}

function table(view, tags, now) {
  if (view.error) return emptyState('warning', 'Leads could not be loaded', view.error, '<button type="button" class="btn ghost" data-action="lead-refresh">Try again</button>');
  if (view.indexing) return emptyState('refresh', 'Preparing your leads', 'This workspace is being indexed for fast search. It only happens once and takes a moment.');
  if (!view.rows.length && view.loading) return emptyState('refresh', 'Loading leads…', '');
  if (!view.rows.length) {
    return Object.keys(view.activeFilter).length
      ? emptyState('filter', 'No leads match these filters.', 'Remove a filter or clear them all.', '<button type="button" class="btn ghost" data-action="lead-clear-filters">Clear filters</button>')
      : emptyState('roster', 'No leads yet.', 'Add contacts in the Roster or import a list from Settings.');
  }
  const maps = lookups(view, tags);
  const more = view.hasMore ? `<div class="lead-more"><button type="button" class="btn ghost" data-action="lead-more" ${view.loadingMore ? 'disabled' : ''}>Showing ${number(view.rows.length)} of ${number(view.total)} · ${view.loadingMore ? 'Loading…' : 'Load more'}</button></div>` : '';
  if (view.mode === 'grid') return `${grid(view, maps, now)}${more}`;
  const pageSelected = view.allMatching || view.rows.every((lead) => view.selected.has(lead.id));
  return `<div class="lead-table-wrap glass" data-scroll-key="leads-list" ${view.loading ? 'aria-busy="true"' : ''}>
    <table class="lead-table">
      <thead><tr>
        <th scope="col" class="col-check"><input type="checkbox" data-action="lead-select-page" ${pageSelected ? 'checked' : ''} aria-label="Select every lead shown"></th>
        ${sortHead(view, 'name', 'Lead', 'col-name')}
        ${sortHead(view, 'company', 'Company', 'col-company')}
        <th scope="col" class="col-tags">Tags</th>
        ${view.remote ? '<th scope="col" class="col-owner">Owner</th>' : ''}
        <th scope="col" class="col-status">Status</th>
        ${sortHead(view, 'lastTouch', 'Last contact', 'col-touch')}
        <th scope="col" class="col-reach"><span class="sr-only">Ways to reach</span></th>
      </tr></thead>
      <tbody>${view.rows.map((lead) => row(lead, view, maps, now)).join('')}</tbody>
    </table>
  </div>
  ${more}`;
}

function tabs(active, view) {
  const items = [['leads', 'Leads'], ['queue', 'Queue'], ...(view.remote ? [['replies', 'Replies']] : []), ['campaigns', 'Campaigns'], ['import', 'Import']];
  const counts = { queue: view.dueCount || 0, replies: view.replyCount || 0 };
  return `<div class="segmented" role="tablist" aria-label="Outreach sections">
    ${items.map(([id, label]) => `<button type="button" role="tab" data-action="lead-tab" data-id="${id}" aria-selected="${active === id ? 'true' : 'false'}">${label}${counts[id] ? ` <span class="count" data-tab-count="${id}">${number(counts[id])}</span>` : ''}</button>`).join('')}
  </div>`;
}

function importPick(imp, now) {
  const past = imp.history.map((entry) => `<li class="import-entry" data-import-id="${esc(entry.id)}">
      <div><strong>${esc(entry.fileName)}</strong>
        <small>${esc(formatRelativeTime(entry.at, now))}${entry.by ? ` by ${esc(entry.by)}` : ''} · ${number(entry.created)} new, ${number(entry.updated)} updated${entry.undoneAt ? ` · undone, ${number(entry.removed)} removed` : ''}</small></div>
      <span class="import-entry-actions">
        ${entry.undoneAt ? '' : `<button type="button" class="btn ghost sm" data-action="import-view" data-id="${esc(entry.id)}">View leads</button>
        ${imp.canImport ? `<button type="button" class="btn ghost sm" data-action="import-undo" data-id="${esc(entry.id)}">Undo</button>` : ''}`}
      </span>
    </li>`).join('');
  return `<section class="panel glass import-panel">
      <h2>Import a list of leads</h2>
      <p class="secondary">Use a .csv or .xlsx file with one lead per row and a header row. Any column layout works: you choose what each column is in the next step, and nothing is saved until you have reviewed it.</p>
      ${imp.canImport
    ? `<label class="btn primary import-file">${icon('upload', 16)}Choose a file<input type="file" data-import-file accept=".csv,.xlsx,text/csv" class="sr-only"></label>`
    : '<p class="muted">Only workspace admins and owners can import leads.</p>'}
      ${imp.error ? `<p class="field-error" role="alert">${esc(imp.error)}</p>` : ''}
    </section>
    ${past ? `<section class="panel glass import-panel"><h2>Recent imports</h2><ul class="import-history">${past}</ul></section>` : ''}`;
}

function importMap(imp, view) {
  const { headers, rows } = imp.table;
  const samples = (index) => rows.slice(0, 3).map((cells) => cells[index]).filter(Boolean).join(' · ');
  const options = imp.options;
  return `<section class="panel glass import-panel">
      <h2>What is in each column?</h2>
      <p class="secondary">${esc(imp.fileName)} · ${plural(rows.length, 'row').replace(/^\d+/, number(rows.length))}. Columns kept as extra fields are stored on each lead.</p>
      <div class="lead-table-wrap"><table class="lead-table import-map">
        <thead><tr><th scope="col">Column in your file</th><th scope="col">Examples</th><th scope="col">Import as</th></tr></thead>
        <tbody>${headers.map((header, index) => `<tr>
          <td><strong>${esc(header)}</strong></td>
          <td class="import-sample">${esc(samples(index)) || '<span class="muted">Empty</span>'}</td>
          <td><select data-import-map="${index}" aria-label="Import ${esc(header)} as">${IMPORT_TARGETS.map(([id, label]) => `<option value="${id}" ${imp.mapping[index] === id ? 'selected' : ''}>${label}</option>`).join('')}</select></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </section>
    <section class="panel glass import-panel">
      <h2>Apply to every lead in this file</h2>
      <div class="form-grid">
        <div class="field wide"><span>Tags</span><div class="tag-picker">${imp.tags.map((tag) => `<label class="tag-option" style="--tag:${esc(tag.color)}"><input type="checkbox" data-import-tag value="${esc(tag.id)}" ${options.tagIds.includes(tag.id) ? 'checked' : ''}><span>${esc(tag.name)}</span></label>`).join('') || '<span class="muted small">No tags yet.</span>'}</div></div>
        <label class="field"><span>New tags</span><input data-import-option="newTags" value="${esc(options.newTags)}" placeholder="e.g. tx, dental, wave-1"><em class="field-hint">Separate with commas</em></label>
        <label class="field"><span>Source</span><input data-import-option="source" value="${esc(options.source)}" placeholder="Where this list came from"></label>
        <label class="field"><span>Add to a list</span><select data-import-option="listId">
          <option value="">No list</option>
          ${imp.lists.map((list) => `<option value="${esc(list.id)}" ${options.listId === list.id ? 'selected' : ''}>${esc(list.name)}</option>`).join('')}
          <option value="new" ${options.listId === 'new' ? 'selected' : ''}>New list…</option>
        </select></label>
        ${options.listId === 'new' ? `<label class="field"><span>New list name</span><input data-import-option="newList" value="${esc(options.newList)}" maxlength="80" placeholder="e.g. Texas dentists, November"></label>` : ''}
        ${view.members.length ? `<label class="field"><span>Owner for new leads</span><select data-import-option="ownerId"><option value="">Unassigned</option>${view.members.map((member) => `<option value="${esc(member.userId)}" ${options.ownerId === member.userId ? 'selected' : ''}>${esc(member.name || member.email)}</option>`).join('')}</select></label>` : ''}
      </div>
      ${imp.error ? `<p class="field-error" role="alert">${esc(imp.error)}</p>` : ''}
      <div class="import-actions">
        <button type="button" class="btn ghost" data-action="import-reset">Choose another file</button>
        <button type="button" class="btn primary" data-action="import-preview">Review import</button>
      </div>
    </section>`;
}

function importPreview(imp) {
  const { counts, problems, sample, ops } = imp.plan;
  const stat = (key, label, value) => `<article class="import-stat" data-import-count="${key}"><strong>${number(value)}</strong><span>${label}</span></article>`;
  const running = imp.step === 'running';
  const nothing = !ops.length;
  return `<section class="panel glass import-panel">
      <h2>Review before importing</h2>
      <p class="secondary">${esc(imp.fileName)} · ${number(counts.rows)} rows read. Nothing has been saved yet.</p>
      <div class="import-stats">
        ${stat('created', 'new leads', counts.created)}
        ${stat('updated', 'existing leads updated', counts.updated)}
        ${stat('unchanged', 'already up to date', counts.unchanged)}
        ${stat('duplicates', 'repeats in the file, merged', counts.duplicates)}
        ${stat('skipped', 'rows skipped', counts.skipped + counts.suppressed)}
        ${stat('companies', 'new companies', counts.companies)}
      </div>
      ${sample.length ? `<h3>First new leads</h3><ul class="import-sample-list">${sample.map((lead) => `<li><strong>${esc(lead.name)}</strong><span class="muted">${esc([lead.company, lead.email, lead.phone].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul>` : ''}
      ${problems.length ? `<h3>${plural(problems.length, 'row').replace(/^\d+/, number(problems.length))} to check</h3>
        <ul class="import-problems">${problems.slice(0, 8).map((problem) => `<li>Row ${problem.row}: ${esc(problem.message)}</li>`).join('')}${problems.length > 8 ? `<li class="muted">and ${number(problems.length - 8)} more</li>` : ''}</ul>` : ''}
      ${imp.error ? `<p class="field-error" role="alert">${esc(imp.error)}</p>` : ''}
      ${running ? `<p class="import-progress" role="status">Saving ${number(imp.progress.done)} of ${number(imp.progress.total)} changes…</p>` : ''}
      <div class="import-actions">
        <button type="button" class="btn ghost" data-action="import-back" ${running ? 'disabled' : ''}>Back</button>
        <button type="button" class="btn primary" data-action="import-apply" ${running || nothing ? 'disabled' : ''}>${nothing ? 'Nothing to import' : `Import ${plural(counts.created, 'lead').replace(/^\d+/, number(counts.created))}${counts.updated ? ` and update ${number(counts.updated)}` : ''}`}</button>
      </div>
    </section>`;
}

function importDone(imp) {
  const { counts, batchId, note } = imp.result;
  return `<section class="panel glass import-panel">
      <h2>Import finished</h2>
      <p class="secondary">${number(counts.created)} new ${counts.created === 1 ? 'lead' : 'leads'} added and ${number(counts.updated)} updated from ${esc(imp.fileName)}.</p>
      ${note ? `<p class="field-error" role="alert">${esc(note)}</p>` : ''}
      <div class="import-actions">
        <button type="button" class="btn ghost" data-action="import-reset">Import another file</button>
        <button type="button" class="btn primary" data-action="import-view" data-id="${esc(batchId)}">View these leads</button>
      </div>
    </section>`;
}

function renderImport(view, now) {
  const imp = view.import;
  const body = imp.step === 'map' ? importMap(imp, view)
    : imp.step === 'preview' || imp.step === 'running' ? importPreview(imp)
      : imp.step === 'done' ? importDone(imp) : importPick(imp, now);
  return `
    <section data-view="outreach" class="view">
      <header class="view-header stagger">
        <div><p class="eyebrow">Outreach</p><h1>Import</h1>${tabs('import', view)}</div>
      </header>
      <div class="import-flow" data-import-step="${imp.step}">${body}</div>
    </section>
  `;
}

export function renderOutreach(ctx) {
  const view = ctx.outreach;
  const { tags, now } = ctx;
  if (view.tab === 'import') return renderImport(view, now);
  if (view.tab === 'queue' || view.tab === 'campaigns' || view.tab === 'replies') {
    const title = { queue: 'Queue', campaigns: 'Campaigns', replies: 'Replies' }[view.tab];
    const body = view.tab === 'queue' ? renderQueue(view.queue, { tags, now })
      : view.tab === 'replies' ? renderReplies(view.replies, { now }) : renderCampaigns(view.campaigns, { team: view.members, remote: view.remote });
    return `
    <section data-view="outreach" class="view">
      <header class="view-header stagger">
        <div><p class="eyebrow">Outreach</p><h1>${title}</h1>${tabs(view.tab, view)}</div>
      </header>
      <div class="outreach-body" data-outreach-tab="${view.tab}">${body}</div>
    </section>
  `;
  }
  const total = `<p class="secondary" data-lead-total>${view.facets ? `${plural(view.total, 'lead').replace(/^\d+/, number(view.total))}${Object.keys(view.activeFilter).length ? ' match' : ''}` : '&nbsp;'}</p>`;
  const searchBox = `<label class="search-box wide">${icon('search', 16)}<input data-search data-lead-search type="search" placeholder="Search name, company, email or title" value="${esc(view.filter.q)}" aria-label="Search leads"></label>`;
  // Grid: title, tabs, count, Filters, Columns, the Grid/List switch and search share one line to save height.
  const header = view.mode === 'grid'
    ? `<header class="view-header lead-toolbar" data-lead-mode="grid">
        <h1>Leads</h1>${tabs('leads', view)}${total}${toolbarButtons(view)}${searchBox}
      </header>`
    : `<header class="view-header stagger" data-lead-mode="list">
        <div><p class="eyebrow">Outreach</p><h1>Leads</h1>${tabs('leads', view)}${total}</div>
        <div class="lead-header-tools">${toolbarButtons(view)}${searchBox}</div>
      </header>`;
  return `
    <section data-view="outreach" class="view" data-lead-view="${view.mode}">
      ${header}
      ${columnPicker(view)}
      ${segments(view)}
      ${chips(view, tags)}
      ${naming(view)}
      <div class="lead-layout" ${view.filtersOpen ? '' : 'data-filters="closed"'}>
        ${view.filtersOpen ? rail(view, tags) : ''}
        <div class="lead-main">
          ${bulkBar(view, tags)}
          ${table(view, tags, now)}
        </div>
      </div>
    </section>
  `;
}
