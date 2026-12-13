/**
 * What to save when a change arrives for a record that someone else has changed since the sender last saw it.
 *
 * Browsers send whole records. Saving a stale whole record over the current one silently undoes whatever happened
 * in between: a bulk reassignment, a tag added to a thousand leads, a do-not-contact flag. So a browser also says
 * which fields it actually changed (`fields`), and only those are taken from it; everything else keeps the
 * server's current value.
 *
 * Pure: (collection, the server's current record, the sender's record, the fields the sender changed) → record to save.
 */

const union = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])];
const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Fields that many people add to at once. Both sides' additions are kept; a removal made on a stale copy is not
// applied, because it cannot be told apart from "never saw the addition".
const CONTACT_SETS = ['tags', 'listIds'];
// Keyed maps, merged key by key: `outreach` is one entry per campaign, `fields` is the extra imported columns.
const CONTACT_MAPS = ['outreach', 'fields'];

export function mergeStale(collection, server, client, fields) {
  const listed = Array.isArray(fields);
  const merged = listed ? { ...server } : { ...client };
  if (listed) {
    for (const field of fields) {
      if (field === 'id' || field === 'createdAt') continue;
      if (!(field in client)) {
        delete merged[field];
        continue;
      }
      if (collection === 'contacts' && CONTACT_SETS.includes(field)) merged[field] = union(server[field], client[field]);
      else if (collection === 'contacts' && CONTACT_MAPS.includes(field) && isMap(server[field]) && isMap(client[field])) {
        merged[field] = { ...server[field], ...client[field] };
      } else merged[field] = client[field];
    }
    if (client.updatedAt) merged.updatedAt = client.updatedAt;
  }
  // A do-not-contact flag is never cleared by a stale copy, even one that lists the field: the sender may not have
  // seen that it was set. Lifting it takes a save made on an up-to-date copy.
  if (collection === 'contacts' && server.doNotContact === true) merged.doNotContact = true;
  merged.id = server.id;
  return merged;
}

/**
 * Workspace settings saved from a stale copy (the sender had not seen the latest save). The sender's settings are kept,
 * except the never-contact list: every entry the server has stays, whatever the sender's copy says, because a removal
 * made on a stale copy cannot be told apart from "never saw the addition" (an opt-out added a moment ago, say).
 * Removing an entry takes a save made on an up-to-date copy. Entries compare as the never-contact check does:
 * case and a leading "@" do not matter. Pure.
 */
export function mergeStaleSettings(server, client) {
  const serverList = Array.isArray(server?.suppression) ? server.suppression : [];
  const clientList = Array.isArray(client?.suppression) ? client.suppression : [];
  const key = (entry) => String(entry ?? '').trim().toLowerCase().replace(/^@/, '');
  const seen = new Set();
  const suppression = [];
  for (const entry of [...serverList, ...clientList]) {
    const k = key(entry);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    suppression.push(entry);
  }
  return { ...client, suppression };
}

/** A browser's list of changed fields, checked. Returns null when it sent none (older clients, new records). */
export function cleanFields(value) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > 80 || value.some((field) => typeof field !== 'string' || !field || field.length > 60)) return undefined;
  return [...new Set(value)];
}
