import { guessMapping, importKeys, planImportUndo, planLeadImport, readLeadFile } from './lead-import.js';
import { validateList } from './validation.js';
import { plural } from './view-helpers.js';

const HISTORY_LIMIT = 20;
/** Reads a File as text or bytes, falling back to FileReader where File has no promise methods. */
function readWith(file, kind) {
  if (typeof file?.[kind] === 'function') return file[kind]();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    if (kind === 'text') reader.readAsText(file);
    else reader.readAsArrayBuffer(file);
  });
}

const blankOptions = () => ({ tagIds: [], newTags: '', listId: '', newList: '', ownerId: '', source: '' });

/**
 * Controller for the Import tab: choose a file, confirm what each column is, review the plan, then save.
 * Each import is remembered in the workspace settings so it can be found again or undone.
 */
export function createLeadImport({ store, cloud = null, render, toast, confirm, navigate, leadHash, now = () => new Date() }) {
  const canImport = () => !cloud || cloud.view().isAdmin;
  const state = { step: 'pick', fileName: '', table: null, mapping: [], options: blankOptions(), plan: null, listOp: null, error: '', progress: null, result: null };

  function reset() {
    Object.assign(state, { step: 'pick', fileName: '', table: null, mapping: [], options: blankOptions(), plan: null, listOp: null, error: '', progress: null, result: null });
  }

  const snapshot = () => ({
    contacts: store.read('contacts'), companies: store.read('companies'), tags: store.read('tags'),
    activities: store.read('activities'), deals: store.read('deals'), customers: store.read('customers'),
  });

  const history = () => (Array.isArray(store.getSettings().imports) ? store.getSettings().imports : []);

  async function load(file) {
    state.error = '';
    try {
      const table = await readLeadFile({ name: file.name || '', text: () => readWith(file, 'text'), bytes: () => readWith(file, 'arrayBuffer') });
      if (!table.headers.length || !table.rows.length) throw new Error('That file has no rows to import. It needs a header row and at least one lead.');
      Object.assign(state, { step: 'map', fileName: file.name || 'File', table, mapping: guessMapping(table.headers), options: blankOptions(), plan: null });
    } catch (error) {
      state.error = /excel|rows to import/i.test(error?.message || '') ? error.message : 'That file could not be read. Use a .csv or .xlsx file.';
    }
    render();
  }

  async function preview() {
    const { options } = state;
    state.error = '';
    if (!['name', 'firstName', 'lastName', 'company'].some((target) => state.mapping.includes(target))) {
      state.error = 'Choose which column holds the name or the company, so each lead can be identified.';
      render();
      return;
    }
    let listId = options.listId || null;
    state.listOp = null;
    const listName = options.newList.trim();
    if (options.listId === 'new') {
      const result = validateList({ name: listName }, { lists: store.read('lists') });
      if (!result.ok) {
        state.error = result.errors[0].message;
        render();
        return;
      }
      const stamp = now().toISOString();
      listId = crypto.randomUUID();
      state.listOp = { op: 'upsert', collection: 'lists', id: listId, data: { id: listId, name: listName, note: `Imported from ${state.fileName}`, createdAt: stamp, updatedAt: stamp } };
    }
    if (cloud) {
      try {
        await cloud.refresh();
      } catch { /* plan against the cached copy when the latest can't be fetched */ }
    }
    let existing = snapshot();
    if (cloud?.partial()) {
      // This device holds only the leads in play, so ask the server which of these people and companies already exist.
      try {
        const found = await cloud.lookupLeads(importKeys({ ...state.table, mapping: state.mapping }));
        const have = { contacts: new Set(existing.contacts.map((item) => item.id)), companies: new Set(existing.companies.map((item) => item.id)) };
        existing = { ...existing, contacts: [...existing.contacts], companies: [...existing.companies] };
        for (const record of found) {
          if (!have[record.collection] || have[record.collection].has(record.id)) continue;
          have[record.collection].add(record.id);
          existing[record.collection].push(record.data);
        }
      } catch (error) {
        state.error = error?.status === 0
          ? 'Reconnect to import: existing leads are checked on the server so nothing is duplicated.'
          : 'Existing leads could not be checked, so the import was not planned. Try again.';
        render();
        return;
      }
    }
    state.plan = planLeadImport({ ...state.table, mapping: state.mapping }, existing, {
      now: now(),
      tagIds: options.tagIds,
      tagNames: options.newTags.split(/[;,]/).map((name) => name.trim()).filter(Boolean),
      listId,
      ownerId: options.ownerId || null,
      source: options.source.trim(),
      suppression: store.getSettings().suppression || [],
    });
    state.step = 'preview';
    render();
  }

  function remember(entry) {
    store.updateSettings({ imports: [entry, ...history().filter((item) => item.id !== entry.id)].slice(0, HISTORY_LIMIT) });
  }

  async function apply() {
    const { plan } = state;
    if (!plan || state.step !== 'preview') return;
    const ops = [...(state.listOp ? [state.listOp] : []), ...plan.ops];
    state.step = 'running';
    state.progress = { done: 0, total: ops.length };
    render();
    let saved = ops.length;
    let note = '';
    try {
      if (cloud) {
        const partial = cloud.partial();
        const result = await cloud.pushChanges(ops, {
          onProgress: (done, total) => {
            state.progress = { done, total };
            render();
          },
          keepLocal: partial ? (item) => item.collection !== 'contacts' && item.collection !== 'companies' : undefined,
        });
        if (partial) await cloud.refresh();
        saved = result.saved;
        if (result.rejected.length) note = `${plural(result.rejected.length, 'record')} could not be saved: ${result.rejected[0].message}`;
      } else {
        store.applyChanges(ops);
      }
    } catch (error) {
      state.step = 'preview';
      state.progress = null;
      state.error = `${error.saved ? `Saved ${error.saved.toLocaleString()} of ${ops.length.toLocaleString()} changes, then stopped. ` : ''}${error.message || 'The import failed.'} Import the same file again to finish: leads already saved will be recognised.`;
      render();
      return;
    }
    remember({ id: plan.batchId, fileName: state.fileName, at: now().toISOString(), by: cloud?.state.me.user.name || '', created: plan.counts.created, updated: plan.counts.updated });
    state.result = { batchId: plan.batchId, counts: plan.counts, saved, note };
    state.step = 'done';
    state.progress = null;
    toast(note ? 'error' : 'success', `Imported ${plural(plan.counts.created, 'new lead')}${plan.counts.updated ? ` and updated ${plan.counts.updated.toLocaleString()}` : ''}`);
    render();
  }

  function undo(batchId) {
    const entry = history().find((item) => item.id === batchId);
    if (!entry) return;
    if (cloud) {
      // The server decides what is safe to remove: this device may not hold the imported leads at all.
      confirm({
        title: 'Undo this import?',
        message: `This removes the leads added from ${entry.fileName} that nobody has worked since, and keeps any your team has contacted, enrolled or linked to a deal. Leads the import only updated are left as they are.`,
        yes: 'Undo import',
        onYes: async () => {
          try {
            const result = await cloud.undoImport(batchId);
            await cloud.refresh();
            store.updateSettings({ imports: history().map((item) => (item.id === batchId ? { ...item, undoneAt: now().toISOString(), removed: result.removed } : item)) });
            if (state.result?.batchId === batchId) reset();
            toast('success', `Removed ${plural(result.removed, 'imported lead')}${result.kept ? ` and kept ${result.kept} already worked` : ''}`);
          } catch (error) {
            toast('error', error?.message || 'The import could not be undone');
          }
          render();
        },
      });
      return;
    }
    const { deletes, kept } = planImportUndo(snapshot(), batchId);
    const leads = deletes.filter((item) => item.collection === 'contacts').length;
    confirm({
      title: 'Undo this import?',
      message: `This removes ${plural(leads, 'lead')} added from ${entry.fileName}${kept ? `, and keeps ${plural(kept, 'lead')} your team has already worked` : ''}. Leads that were only updated by the import are left as they are.`,
      yes: 'Undo import',
      onYes: () => {
        store.transaction(() => {
          for (const item of deletes) store.delete(item.collection, item.id);
          store.updateSettings({ imports: history().map((item) => (item.id === batchId ? { ...item, undoneAt: now().toISOString(), removed: leads } : item)) });
        });
        if (state.result?.batchId === batchId) reset();
        toast('success', `Removed ${plural(leads, 'imported lead')}`);
      },
    });
  }

  return {
    state,

    view() {
      return { ...state, canImport: canImport(), history: history(), tags: store.read('tags'), lists: store.read('lists') };
    },

    handleAction(action, el) {
      switch (action) {
        case 'import-preview': preview(); return true;
        case 'import-back': state.step = 'map'; state.error = ''; render(); return true;
        case 'import-apply': apply(); return true;
        case 'import-reset': reset(); render(); return true;
        case 'import-undo': undo(el.dataset.id); return true;
        case 'import-view': navigate(leadHash({ filter: { importBatch: el.dataset.id } })); return true;
        default: return false;
      }
    },

    handleInput(el) {
      const option = el.dataset.importOption;
      if (!option || el.tagName === 'SELECT') return false;
      state.options[option] = el.value;
      return true;
    },

    handleChange(el) {
      if (el.hasAttribute('data-import-file')) {
        if (el.files?.[0] && canImport()) load(el.files[0]);
        return true;
      }
      if (el.dataset.importMap != null) {
        state.mapping[Number(el.dataset.importMap)] = el.value;
        render();
        return true;
      }
      if (el.hasAttribute('data-import-tag')) {
        const { tagIds } = state.options;
        state.options.tagIds = el.checked ? [...new Set([...tagIds, el.value])] : tagIds.filter((id) => id !== el.value);
        return true;
      }
      if (el.dataset.importOption && el.tagName === 'SELECT') {
        state.options[el.dataset.importOption] = el.value;
        render();
        return true;
      }
      return false;
    },
  };
}
