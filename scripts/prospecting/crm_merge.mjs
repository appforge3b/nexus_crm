/**
 * Safe merge helpers for Section 504 CRM synchronization.
 * Preserves live rep status, notes, and existing tags while appending new enrichment.
 */

export function mergeCompany(existing, incoming, stamp) {
  if (!existing) return { ...incoming, createdAt: stamp, updatedAt: stamp };
  return {
    ...existing,
    website: existing.website || incoming.website,
    industry: existing.industry || incoming.industry,
    notes: existing.notes?.includes('Section 504 Wave 1')
      ? existing.notes
      : [existing.notes, incoming.notes].filter(Boolean).join('\n\n'),
    updatedAt: stamp,
  };
}

export function mergeContact(existing, incoming, stamp) {
  if (!existing) return { ...incoming, createdAt: stamp, updatedAt: stamp };
  const mergedTags = [...new Set([...(existing.tags || []), ...(incoming.tags || [])])];
  return {
    ...existing,
    email: existing.email || incoming.email,
    phone: existing.phone || incoming.phone,
    title:
      existing.title && existing.title !== 'Practice manager or administrator'
        ? existing.title
        : incoming.title,
    status: existing.status || incoming.status,
    tags: mergedTags,
    notes: existing.notes?.includes('Section 504 Wave 1')
      ? existing.notes
      : [existing.notes, incoming.notes].filter(Boolean).join('\n\n'),
    updatedAt: stamp,
  };
}
