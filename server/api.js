import { isStaging, sendToLabel } from './app-env.js';
import { cleanFields, mergeStale, mergeStaleSettings } from './merge.js';
import { HttpError, json, rawJson, readJson } from './http.js';
import { newId } from './crypto.js';
import { setSessionTenant } from './session.js';
import {
  COLLECTIONS,
  acceptInvitations,
  assertRole,
  createTenant,
  getTenant,
  listTenants,
  membershipsFor,
  slugTaken,
  tenantRepo,
  updateTenant,
} from './repo.js';
import { validateImport, validateRecord } from '../js/validation.js';
import { migrate, needsMigration } from '../js/migrate.js';
import { defaultSettings } from '../js/settings.js';
import { approvalModeOf } from '../js/campaigns.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TENANT_ID = /^tnt_[a-z0-9][a-z0-9_-]{2,39}$/;
const MAX_OPS = 500;
const MAX_RECORD_BYTES = 256_000;
const MAX_PAGE = 5000;
const RANK = { member: 0, admin: 1, owner: 2 };

function cleanName(value, label = 'Name') {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, 'bad_name', `${label} is required`);
  if (name.length > 80) throw new HttpError(400, 'bad_name', `${label} must be 80 characters or fewer`);
  return name;
}

function cleanEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) throw new HttpError(400, 'bad_email', 'Enter a valid email address');
  return email;
}

export function slugify(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 40) || 'workspace';
}

function tenantView(tenant, role) {
  return tenant ? { id: tenant.tenantId ?? tenant.id, name: tenant.name, slug: tenant.slug, role } : null;
}

/* ───────────── account ───────────── */

export async function me(ctx) {
  const { db, auth, now } = ctx;
  const accepted = await acceptInvitations(db, auth.user, now);
  let memberships = auth.memberships;
  if (accepted) {
    memberships = await membershipsFor(db, auth.user.id);
    if (!auth.tenantId && memberships.length === 1) {
      await setSessionTenant(db, auth.session.tokenHash, memberships[0].tenantId);
      auth.tenantId = memberships[0].tenantId;
      auth.role = memberships[0].role;
    }
  }
  const current = memberships.find((item) => item.tenantId === auth.tenantId) ?? null;
  return json({
    user: auth.user,
    superAdmin: auth.superAdmin,
    tenant: current ? tenantView(current, current.role) : null,
    memberships,
    // Only the staging copy says so, and the app then shows a banner on every page. Production answers as before.
    ...(isStaging(ctx.env) ? { environment: 'staging', stagingSendTo: sendToLabel(ctx.env) } : {}),
  });
}

export async function switchTenant(ctx) {
  const { tenantId } = await readJson(ctx.request);
  const target = ctx.auth.memberships.find((item) => item.tenantId === tenantId);
  if (!target) throw new HttpError(404, 'not_member', 'You are not a member of that workspace');
  await setSessionTenant(ctx.db, ctx.auth.session.tokenHash, target.tenantId);
  ctx.auth.tenantId = target.tenantId;
  ctx.auth.role = target.role;
  return me(ctx);
}

export async function renameWorkspace(ctx) {
  const { name } = await readJson(ctx.request);
  const tenant = await tenantRepo(ctx.db, ctx.auth.tenantId).rename(cleanName(name, 'Workspace name'));
  return json({ tenant: tenantView(tenant, ctx.auth.role) });
}

/* ───────────── members and invitations ───────────── */

export async function listMembers(ctx) {
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  const members = (await repo.members()).map((member) => ({ ...member, you: member.userId === ctx.auth.user.id }));
  const invitations = RANK[ctx.auth.role] >= RANK.admin ? await repo.invitations(ctx.now) : [];
  return json({ members, invitations });
}

export async function updateMember(ctx) {
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  const role = assertRole((await readJson(ctx.request)).role);
  const target = await repo.membership(ctx.params.userId);
  if (!target) throw new HttpError(404, 'not_found', 'That person is not in this workspace');
  if ((role === 'owner' || target.role === 'owner') && ctx.auth.role !== 'owner') {
    throw new HttpError(403, 'forbidden', 'Only an owner can change owners');
  }
  if (target.role === 'owner' && role !== 'owner' && (await repo.ownerCount()) <= 1) {
    throw new HttpError(409, 'last_owner', 'A workspace needs at least one owner');
  }
  await repo.setRole(ctx.params.userId, role);
  return listMembers(ctx);
}

export async function removeMember(ctx) {
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  const self = ctx.params.userId === ctx.auth.user.id;
  if (!self && RANK[ctx.auth.role] < RANK.admin) throw new HttpError(403, 'forbidden', 'Only admins can remove people');
  const target = await repo.membership(ctx.params.userId);
  if (!target) throw new HttpError(404, 'not_found', 'That person is not in this workspace');
  if (target.role === 'owner' && !self && ctx.auth.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only an owner can remove an owner');
  if (target.role === 'owner' && (await repo.ownerCount()) <= 1) throw new HttpError(409, 'last_owner', 'A workspace needs at least one owner');
  await repo.removeMember(ctx.params.userId);
  return listMembers(ctx);
}

export async function createInvitation(ctx) {
  const body = await readJson(ctx.request);
  const email = cleanEmail(body.email);
  const role = assertRole(body.role || 'member');
  if (role === 'owner' && ctx.auth.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only an owner can invite another owner');
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  if (await repo.isMemberEmail(email)) throw new HttpError(409, 'already_member', `${email} is already in this workspace`);
  const invitation = await repo.invite({ email, role, invitedBy: ctx.auth.user.id, now: ctx.now });
  return json({ invitation }, { status: 201 });
}

export async function revokeInvitation(ctx) {
  const removed = await tenantRepo(ctx.db, ctx.auth.tenantId).revokeInvitation(ctx.params.id);
  if (!removed) throw new HttpError(404, 'not_found', 'That invitation no longer exists');
  return listMembers(ctx);
}

/* ───────────── super admin: tenants ───────────── */

export async function adminListTenants(ctx) {
  return json({ tenants: await listTenants(ctx.db, ctx.now) });
}

export async function adminCreateTenant(ctx) {
  const body = await readJson(ctx.request);
  const name = cleanName(body.name, 'Company name');
  const ownerEmail = cleanEmail(body.ownerEmail);
  const id = body.id ? String(body.id).trim().toLowerCase() : newId('tnt');
  if (!TENANT_ID.test(id)) throw new HttpError(400, 'bad_tenant_id', 'Tenant ID must look like tnt_acme (lowercase letters, numbers, - or _)');
  if (await getTenant(ctx.db, id)) throw new HttpError(409, 'tenant_exists', `${id} is already taken`);
  const base = slugify(name);
  let slug = base;
  for (let n = 2; await slugTaken(ctx.db, slug); n += 1) slug = `${base}-${n}`;
  const tenant = await createTenant(ctx.db, { id, name, slug, createdBy: ctx.auth.user.id, now: ctx.now });
  const invitation = await tenantRepo(ctx.db, id).invite({ email: ownerEmail, role: 'owner', invitedBy: ctx.auth.user.id, now: ctx.now });
  return json({ tenant, invitation }, { status: 201 });
}

export async function adminUpdateTenant(ctx) {
  const body = await readJson(ctx.request);
  if (!(await getTenant(ctx.db, ctx.params.id))) throw new HttpError(404, 'not_found', 'No such tenant');
  const changes = {};
  if (body.name !== undefined) changes.name = cleanName(body.name, 'Company name');
  if (body.status !== undefined) {
    if (!['active', 'suspended'].includes(body.status)) throw new HttpError(400, 'bad_status', 'Status must be active or suspended');
    changes.status = body.status;
  }
  return json({ tenant: await updateTenant(ctx.db, ctx.params.id, changes) });
}

export async function adminInvite(ctx) {
  const body = await readJson(ctx.request);
  if (!(await getTenant(ctx.db, ctx.params.id))) throw new HttpError(404, 'not_found', 'No such tenant');
  const invitation = await tenantRepo(ctx.db, ctx.params.id)
    .invite({ email: cleanEmail(body.email), role: assertRole(body.role || 'owner'), invitedBy: ctx.auth.user.id, now: ctx.now });
  return json({ invitation }, { status: 201 });
}

/* ───────────── data sync ───────────── */

export async function pull(ctx) {
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  const raw = ctx.url.searchParams.get('since');
  const since = raw == null || raw === '' ? null : Number(raw);
  if (since != null && (!Number.isInteger(since) || since < 0)) throw new HttpError(400, 'bad_cursor', 'since must be a cursor from an earlier response');
  const rawLimit = ctx.url.searchParams.get('limit');
  if (rawLimit != null) {
    // Paged pull: the client follows `next` until it is null. Without `limit` the whole result comes back at once.
    const limit = Math.min(Math.max(Number(rawLimit) || 0, 1), MAX_PAGE);
    const after = ctx.url.searchParams.get('after') || null;
    // `scope=auto` lets a large workspace send only the leads in play (server/working-set.js). A browser whose cache
    // was built under the other scope (`have`) starts again from a snapshot, as one whose cursor is ahead does.
    const scope = ctx.url.searchParams.get('scope') === 'auto'
      ? await repo.syncScope(Number(ctx.env.WORKING_SET_MIN) || undefined, ctx.now)
      : 'full';
    const have = ctx.url.searchParams.get('have');
    const restart = since != null && (since > (await repo.cursor()) || (have != null && have !== '' && have !== scope));
    return rawJson(await repo.page({ since: restart ? null : since, after: restart ? null : after, limit, scope }));
  }
  if (since != null) {
    const delta = await repo.changesSince(since);
    if (since <= delta.cursor) return json({ mode: 'delta', ...delta });
  }
  return json({ mode: 'snapshot', ...(await repo.snapshot()) });
}

function checkOp(op) {
  if (!op || typeof op !== 'object') return 'Change is invalid';
  if (op.op === 'settings') {
    if (!op.data || typeof op.data !== 'object' || Array.isArray(op.data)) return 'Settings must be an object';
    if (op.baseVersion != null && !Number.isInteger(op.baseVersion)) return 'Settings version is invalid';
    return JSON.stringify(op.data).length > MAX_RECORD_BYTES ? 'Settings are too large' : null;
  }
  if (!COLLECTIONS.includes(op.collection)) return 'Unknown collection';
  if (typeof op.id !== 'string' || !op.id || op.id.length > 100) return 'Record id is invalid';
  if (op.op === 'delete') return null;
  if (op.op !== 'upsert') return 'Unknown change type';
  if (op.data?.id !== op.id) return 'Record id does not match';
  if (cleanFields(op.fields) === undefined) return 'Changed fields list is invalid';
  if (JSON.stringify(op.data).length > MAX_RECORD_BYTES) return 'Record is too large';
  const result = validateRecord(op.collection, op.data);
  return result.ok ? null : result.errors.map((error) => error.message).join(', ');
}

/**
 * Only admins and owners decide how a campaign's emails are approved. A member's change to approvalMode is refused;
 * a member's save that only carries an older value along (other fields changed) keeps the stored value instead.
 */
async function guardApprovalMode(repo, latest, rejected) {
  const keys = [...latest].filter(([, op]) => op.op === 'upsert' && op.collection === 'campaigns').map(([key]) => key);
  if (!keys.length) return;
  const stored = await repo.current(keys);
  for (const key of keys) {
    const op = latest.get(key);
    const before = approvalModeOf(stored.get(key)?.data);
    if (approvalModeOf(op.data) === before) continue;
    if (Array.isArray(op.fields) && !op.fields.includes('approvalMode')) {
      latest.set(key, { ...op, data: { ...op.data, approvalMode: before } });
      continue;
    }
    latest.delete(key);
    rejected.push({ collection: op.collection, id: op.id, op: op.op, message: 'Only admins and owners can change how a campaign’s emails are approved' });
  }
}

export async function push(ctx) {
  const body = await readJson(ctx.request, 8_000_000);
  if (!Array.isArray(body.ops)) throw new HttpError(400, 'bad_ops', 'ops must be an array');
  if (body.ops.length > MAX_OPS) throw new HttpError(413, 'too_many_ops', `Send at most ${MAX_OPS} changes at a time`);

  const rejected = [];
  const latest = new Map();
  let settings = null;
  let settingsBase = null;
  for (const op of body.ops) {
    const problem = checkOp(op);
    if (problem) {
      rejected.push({ collection: op?.collection ?? null, id: op?.id ?? null, op: op?.op ?? null, message: problem });
      continue;
    }
    if (op.op === 'settings') {
      settings = op.data;
      settingsBase = op.baseVersion ?? null;
    } else latest.set(`${op.collection}/${op.id}`, op.op === 'upsert' ? { ...op, fields: cleanFields(op.fields) } : op);
  }

  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  if (RANK[ctx.auth.role] < RANK.admin) await guardApprovalMode(repo, latest, rejected);
  if (!latest.size && !settings) {
    return json({ cursor: await repo.cursor(), results: [], rejected, conflicts: [], merged: [], settingsVersion: null });
  }

  // A change is stale when the record has moved on since the sender last saw it (or the sender never had a version,
  // as with leads fetched on demand). Stale upserts are merged field by field (server/merge.js) instead of being
  // saved whole, and each merge is only written if the record is still at the version it was merged against.
  const rowFor = (op, data, version) => ({ c: op.collection, i: op.id, d: JSON.stringify(data), x: 0, ...(version ? { v: version } : {}) });
  const conflicts = [];
  const merged = [];
  const written = new Map();
  let pending = [...latest.entries()];
  let outcome = null;
  // Settings are saved as sent only when the sender saw the latest version. A stale save (or one from a browser that
  // sends no version) is merged so that it never removes a never-contact entry (server/merge.js mergeStaleSettings).
  // Each settings write names the version it was computed from, and is merged again if someone else saved first.
  let writeSettings = settings;
  let settingsMerged = false;
  for (let attempt = 0; pending.length || writeSettings; attempt += 1) {
    let settingsGuard = null;
    let toWrite = null;
    if (writeSettings) {
      const current = await repo.settings();
      settingsGuard = current.version;
      if (settingsBase != null && settingsBase === current.version) toWrite = writeSettings;
      else {
        toWrite = current.data ? mergeStaleSettings(current.data, writeSettings) : writeSettings;
        settingsMerged = settingsMerged || Boolean(current.data);
      }
    }
    const versions = await repo.versions(pending.map(([key]) => key));
    const stale = pending.filter(([key, op]) => op.op === 'upsert' && versions.has(key) && versions.get(key) !== op.baseVersion
      && (op.baseVersion != null || op.fields));
    const currents = await repo.current(stale.map(([key]) => key));
    const rows = [];
    const guarded = new Map();
    for (const [key, op] of pending) {
      if (op.op === 'delete') {
        rows.push({ c: op.collection, i: op.id, d: null, x: 1 });
        continue;
      }
      const now = currents.get(key);
      if (!now) {
        rows.push(rowFor(op, op.data));
        continue;
      }
      const data = mergeStale(op.collection, now.data, op.data, op.fields);
      rows.push(rowFor(op, data, now.version));
      guarded.set(key, op);
    }
    outcome = await repo.write({ rows, settings: toWrite, settingsBase: settingsGuard, userId: ctx.auth.user.id, now: ctx.now });
    if (writeSettings && !outcome.settingsWritten) {
      // Someone saved the settings between our read and our write: merge against theirs next time round.
      settingsBase = null;
      if (attempt >= 3) {
        rejected.push({ collection: null, id: null, op: 'settings', message: 'The settings are being changed by someone else. Try again.' });
        writeSettings = null;
      }
    } else writeSettings = null;
    for (const item of outcome.written) written.set(`${item.collection}/${item.id}`, item);
    for (const [key, op] of guarded) {
      if (!written.has(key)) continue;
      (op.fields ? merged : conflicts).push({ collection: op.collection, id: op.id });
    }
    // Anything guarded that was not saved lost a race with another write: merge it again against the newer record.
    pending = [...guarded].filter(([key]) => !written.has(key));
    if (attempt >= 3 && pending.length) {
      for (const [, op] of pending) rejected.push({ collection: op.collection, id: op.id, op: op.op, message: 'This record is being changed by someone else. Try again.' });
      pending = [];
    }
  }
  return json({
    cursor: outcome.cursor,
    results: [...written.values()],
    rejected,
    conflicts,
    merged,
    settingsVersion: settings ? outcome.settingsVersion : null,
    // True when the settings saved are not exactly what was sent (never-contact entries were kept): fetch them again.
    settingsMerged,
  });
}

export async function importDocument(ctx) {
  const body = await readJson(ctx.request, 10_000_000);
  const document = body.document;
  if (!validateImport(document).ok) throw new HttpError(400, 'bad_import', 'That file is not a NEXUS backup');
  const repo = tenantRepo(ctx.db, ctx.auth.tenantId);
  if ((await repo.liveCount()) > 0) {
    throw new HttpError(409, 'not_empty', 'Import is only available while the workspace is empty. Clear the data first.');
  }
  const state = needsMigration(document) ? migrate(document, { now: ctx.now }) : document;
  const rows = [];
  const counts = {};
  for (const collection of COLLECTIONS) {
    counts[collection] = 0;
    for (const record of state[collection] || []) {
      if (!record || typeof record.id !== 'string' || !record.id) continue;
      rows.push({ c: collection, i: record.id, d: JSON.stringify(record), x: 0 });
      counts[collection] += 1;
    }
  }
  const settings = state.settings && typeof state.settings === 'object' ? state.settings : defaultSettings();
  const outcome = await repo.write({ rows, settings, userId: ctx.auth.user.id, now: ctx.now });
  return json({ cursor: outcome.cursor, counts });
}

export async function clearData(ctx) {
  const outcome = await tenantRepo(ctx.db, ctx.auth.tenantId).clear({ settings: defaultSettings(), userId: ctx.auth.user.id, now: ctx.now });
  return json(outcome);
}
