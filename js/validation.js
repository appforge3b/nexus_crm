import { LEAD_STATUSES } from './lead-filter.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const IMPORT_KEYS = ['contacts', 'deals', 'activities', 'customers', 'orders', 'tags'];

function fail(errors) {
  return { ok: false, errors };
}

function ok(value) {
  return { ok: true, value, errors: [] };
}

export function validateContact(data, { tags = [] } = {}) {
  const errors = [];
  if (!String(data?.name ?? '').trim()) errors.push({ field: 'name', message: 'Name is required' });
  const email = String(data?.email ?? '').trim();
  if (email && !EMAIL.test(email)) errors.push({ field: 'email', message: 'Email is invalid' });
  const known = new Set(tags.map((tag) => tag.id));
  if (Array.isArray(data?.tags) && data.tags.some((id) => !known.has(id))) {
    errors.push({ field: 'tags', message: 'Unknown tag' });
  }
  if (data?.leadStatus != null && !LEAD_STATUSES.includes(data.leadStatus)) errors.push({ field: 'leadStatus', message: 'Unknown lead status' });
  const linkedin = String(data?.linkedin ?? '').trim();
  if (linkedin && !/^https?:\/\/\S+$/i.test(linkedin)) errors.push({ field: 'linkedin', message: 'LinkedIn must be a link starting with https://' });
  return errors.length ? fail(errors) : ok(data);
}

/** A named, hand-picked group of leads. Membership lives on each contact as `listIds`. */
export function validateList(data, { lists = [] } = {}) {
  const name = String(data?.name ?? '').trim();
  if (!name) return fail([{ field: 'name', message: 'List name is required' }]);
  if (name.length > 80) return fail([{ field: 'name', message: 'List name must be 80 characters or fewer' }]);
  if (lists.some((list) => list.id !== data?.id && String(list.name).trim().toLowerCase() === name.toLowerCase())) {
    return fail([{ field: 'name', message: 'A list with that name already exists' }]);
  }
  return ok(data);
}

const CAMPAIGN_STATUSES = ['draft', 'active', 'paused', 'done'];
const STEP_CHANNELS = ['email', 'call', 'linkedin'];

/** An outreach campaign: who it is for and the sequence of touches each lead gets. */
export function validateCampaign(data) {
  const errors = [];
  const name = String(data?.name ?? '').trim();
  if (!name) errors.push({ field: 'name', message: 'Campaign name is required' });
  else if (name.length > 80) errors.push({ field: 'name', message: 'Campaign name must be 80 characters or fewer' });
  if (data?.status != null && !CAMPAIGN_STATUSES.includes(data.status)) errors.push({ field: 'status', message: 'Unknown campaign status' });
  // How its emails are approved: one at a time (the default, also when the field is missing) or in batches.
  if (data?.approvalMode != null && !['single', 'batch'].includes(data.approvalMode)) errors.push({ field: 'approvalMode', message: 'Emails are approved one at a time or in batches' });
  const steps = data?.steps;
  if (!Array.isArray(steps) || steps.length > 12) errors.push({ field: 'steps', message: 'A campaign has between 1 and 12 steps' });
  else {
    for (const step of steps) {
      if (!step || !STEP_CHANNELS.includes(step.channel) || !Number.isInteger(step.dayOffset) || step.dayOffset < 0 || step.dayOffset > 365) {
        errors.push({ field: 'steps', message: 'Each step needs a channel and a day from 0 to 365' });
        break;
      }
    }
  }
  return errors.length ? fail(errors) : ok(data);
}

/** A saved lead filter: the filter itself plus how to sort the results. */
export function validateSegment(data) {
  const name = String(data?.name ?? '').trim();
  if (!name) return fail([{ field: 'name', message: 'Give this view a name' }]);
  if (name.length > 60) return fail([{ field: 'name', message: 'Name must be 60 characters or fewer' }]);
  if (!data.filter || typeof data.filter !== 'object' || Array.isArray(data.filter)) return fail([{ field: 'filter', message: 'Saved view is invalid' }]);
  return ok(data);
}

export function validateDeal(data, { contacts = [] } = {}) {
  const errors = [];
  if (!String(data?.title ?? '').trim()) errors.push({ field: 'title', message: 'Title is required' });
  if (!String(data?.contactId ?? '').trim()) errors.push({ field: 'contactId', message: 'Contact is required' });
  else if (!contacts.some((contact) => contact.id === data.contactId)) {
    errors.push({ field: 'contactId', message: 'Contact is required' });
  }
  const value = Number(data?.value);
  if (!Number.isFinite(value) || value < 0) errors.push({ field: 'value', message: 'Value must be zero or greater' });
  if (data?.stage === 'lost' && !String(data?.lostReason ?? '').trim()) {
    errors.push({ field: 'lostReason', message: 'Lost reason is required' });
  }
  return errors.length ? fail(errors) : ok(data);
}

function dealIncludes(deal, contact, contactId) {
  if (deal.contactId === contactId) return true;
  if ((deal.stakeholders || []).some((item) => item.contactId === contactId)) return true;
  return Boolean(deal.companyId && contact?.companyId && deal.companyId === contact.companyId);
}

export function validateCompany(data, { companies = [] } = {}) {
  const errors = [];
  const name = String(data?.name ?? '').trim();
  if (!name) errors.push({ field: 'name', message: 'Company name is required' });
  else if (companies.some((company) => company.id !== data?.id && company.name.trim().toLowerCase() === name.toLowerCase())) {
    errors.push({ field: 'name', message: 'A company with that name already exists' });
  }
  return errors.length ? fail(errors) : ok(data);
}

export function validateActivity(data, { contacts = [], deals = [] } = {}) {
  const errors = [];
  if (!String(data?.contactId ?? '').trim() || !contacts.some((contact) => contact.id === data.contactId)) {
    errors.push({ field: 'contact', message: 'Contact is required' });
  }
  if (!String(data?.title ?? '').trim()) errors.push({ field: 'title', message: 'Title is required' });
  if (!String(data?.date ?? '').trim()) errors.push({ field: 'date', message: 'Date is required' });
  if (data?.dealId) {
    const deal = deals.find((item) => item.id === data.dealId);
    const contact = contacts.find((item) => item.id === data.contactId);
    if (!deal || !dealIncludes(deal, contact, data.contactId)) {
      errors.push({ field: 'deal', message: 'Deal does not belong to this contact' });
    }
  }
  if (data?.duration != null && data.duration !== '' && Number(data.duration) < 0) {
    errors.push({ field: 'duration', message: 'Duration must be zero or greater' });
  }
  return errors.length ? fail(errors) : ok(data);
}

export function validateOrder(data) {
  const errors = [];
  if (!String(data?.description ?? '').trim()) errors.push({ field: 'description', message: 'Description is required' });
  const amount = Number(data?.amount);
  if (!Number.isFinite(amount) || amount < 0) errors.push({ field: 'amount', message: 'Amount must be zero or greater' });
  if (!String(data?.date ?? '').trim()) errors.push({ field: 'date', message: 'Date is required' });
  return errors.length ? fail(errors) : ok(data);
}

export function validateTag(data, { tags = [] } = {}) {
  const errors = [];
  const name = String(data?.name ?? '').trim();
  if (!name) errors.push({ field: 'name', message: 'Tag name is required' });
  else if (tags.some((tag) => tag.name.toLowerCase() === name.toLowerCase())) {
    errors.push({ field: 'name', message: 'Tag already exists' });
  }
  if (!HEX.test(String(data?.color ?? '').trim())) errors.push({ field: 'color', message: 'Color must be a hex code' });
  if (errors.some((error) => error.message === 'Tag already exists') && HEX.test(String(data?.color ?? '').trim())) {
    return fail(errors.filter((error) => error.message === 'Tag already exists'));
  }
  return errors.length ? fail(errors) : ok(data);
}

/**
 * Field-level checks for one synced record. Cross-record references (does the contact exist?)
 * are the client's job, because records may arrive in any order.
 */
export function validateRecord(collection, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.id !== 'string' || !data.id) {
    return fail([{ field: 'id', message: 'Record is invalid' }]);
  }
  switch (collection) {
    case 'contacts':
      return validateContact(data, { tags: (Array.isArray(data.tags) ? data.tags : []).map((id) => ({ id })) });
    case 'companies':
      return validateCompany(data);
    case 'deals':
      return validateDeal(data, { contacts: [{ id: data.contactId }] });
    case 'activities':
      return validateActivity(data, {
        contacts: [{ id: data.contactId }],
        deals: data.dealId ? [{ id: data.dealId, contactId: data.contactId }] : [],
      });
    case 'orders':
      return validateOrder(data);
    case 'tags':
      return validateTag(data);
    case 'lists':
      return validateList(data);
    case 'segments':
      return validateSegment(data);
    case 'campaigns':
      return validateCampaign(data);
    case 'customers':
      return ok(data);
    default:
      return fail([{ field: 'collection', message: 'Unknown collection' }]);
  }
}

export function validateImport(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail([{ field: 'document', message: 'Import is invalid' }]);
  }
  const errors = [];
  for (const key of IMPORT_KEYS) {
    if (!Array.isArray(parsed[key])) errors.push({ field: key, message: `${key} must be an array` });
  }
  if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings)) {
    errors.push({ field: 'settings', message: 'settings must be an object' });
  }
  if (typeof parsed.version !== 'number') errors.push({ field: 'version', message: 'version is required' });
  else if (parsed.version >= 2 && !Array.isArray(parsed.companies)) {
    errors.push({ field: 'companies', message: 'companies must be an array' });
  }
  return errors.length ? fail(errors) : ok(parsed);
}
