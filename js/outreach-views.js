import { esc, icon } from './markup.js';
import { avatar, emptyState, plural } from './view-helpers.js';
import { formatRelativeTime } from './format.js';
import { LEAD_STATUSES, LEAD_STATUS_LABELS } from './lead-filter.js';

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

function ownerName(view, id) {
  if (!id) return 'Unassigned';
  const member = view.members.find((item) => item.userId === id);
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
    ...filter.has.map((field) => chip(`Has ${field === 'linkedin' ? 'LinkedIn' : field}`, 'has', field)),
    filter.touched === 'never' ? chip('Never contacted', 'touched') : '',
    filter.touched === 'yes' ? chip('Contacted', 'touched') : '',
    filter.dnc === 'exclude' ? chip('Hiding do not contact', 'dnc') : '',
    filter.dnc === 'only' ? chip('Do not contact only', 'dnc') : '',
    filter.source ? chip(`Source: ${filter.source}`, 'source') : '',
    filter.importBatch ? chip('One import', 'importBatch') : '',
    filter.scoreMin != null ? chip(`Score ${filter.scoreMin}+`, 'scoreMin') : '',
  ].filter(Boolean);
  if (!items.length) return '';
  return `<div class="filter-chips">${items.join('')}<button type="button" class="link-btn" data-action="lead-clear-filters">Clear all</button></div>`;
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

function row(lead, view, tags, now) {
  const checked = view.allMatching || view.selected.has(lead.id);
  const tagObjects = lead.tags.map((id) => tags.find((tag) => tag.id === id)).filter(Boolean);
  const shown = tagObjects.slice(0, 3);
  const extra = tagObjects.length - shown.length;
  const reach = [lead.email ? icon('email', 13) : '', lead.phone ? icon('call', 13) : '', lead.linkedin ? icon('link', 13) : ''].join('');
  return `<tr data-lead-id="${esc(lead.id)}" ${checked ? 'data-selected="true"' : ''} ${lead.doNotContact ? 'data-dnc="true"' : ''}>
    <td class="col-check"><input type="checkbox" data-lead-select="${esc(lead.id)}" ${checked ? 'checked' : ''} aria-label="Select ${esc(lead.name)}"></td>
    <td class="col-name">
      <button type="button" class="lead-name" data-link="contact" data-id="${esc(lead.id)}">${avatar(lead.name, 'sm')}<span><strong>${esc(lead.name)}</strong><small>${esc(lead.title || lead.email || '')}</small></span></button>
    </td>
    <td class="col-company">${esc(lead.company)}</td>
    <td class="col-tags"><div class="tags">${shown.map((tag) => `<span class="tag" data-tag style="--tag:${esc(tag.color || '#6366f1')}">${esc(tag.name)}</span>`).join('')}${extra > 0 ? `<span class="tag more">+${extra}</span>` : ''}</div></td>
    ${view.remote ? `<td class="col-owner">${lead.ownerId ? esc(ownerName(view, lead.ownerId)) : '<span class="muted">Unassigned</span>'}</td>` : ''}
    <td class="col-status"><span class="lead-status" data-lead-status="${esc(lead.leadStatus)}">${esc(LEAD_STATUS_LABELS[lead.leadStatus] || lead.leadStatus)}</span>${lead.doNotContact ? '<span class="lead-status" data-lead-status="dnc">Do not contact</span>' : ''}</td>
    <td class="col-touch">${lead.lastTouchAt ? `${esc(formatRelativeTime(lead.lastTouchAt, now))}<small>${plural(lead.touchCount, 'touch', 'touches')}</small>` : '<span class="muted">Never</span>'}</td>
    <td class="col-reach">${reach}</td>
  </tr>`;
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
  const pageSelected = view.allMatching || view.rows.every((lead) => view.selected.has(lead.id));
  return `<div class="lead-table-wrap glass" ${view.loading ? 'aria-busy="true"' : ''}>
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
      <tbody>${view.rows.map((lead) => row(lead, view, tags, now)).join('')}</tbody>
    </table>
  </div>
  ${view.hasMore ? `<div class="lead-more"><button type="button" class="btn ghost" data-action="lead-more">Showing ${number(view.rows.length)} of ${number(view.total)} · Load more</button></div>` : ''}`;
}

export function renderOutreach(ctx) {
  const view = ctx.outreach;
  const { tags, now } = ctx;
  return `
    <section data-view="outreach" class="view">
      <header class="view-header stagger">
        <div><p class="eyebrow">Outreach</p><h1>Leads</h1><p class="secondary" data-lead-total>${view.facets ? `${plural(view.total, 'lead').replace(/^\d+/, number(view.total))}${Object.keys(view.activeFilter).length ? ' match' : ''}` : '&nbsp;'}</p></div>
        <label class="search-box wide">${icon('search', 16)}<input data-search data-lead-search type="search" placeholder="Search name, company, email or title" value="${esc(view.filter.q)}" aria-label="Search leads"></label>
      </header>
      ${chips(view, tags)}
      <div class="lead-layout">
        ${rail(view, tags)}
        <div class="lead-main">
          ${bulkBar(view, tags)}
          ${table(view, tags, now)}
        </div>
      </div>
    </section>
  `;
}
