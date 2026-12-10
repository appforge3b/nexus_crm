import { describe, expect, it } from 'vitest';
import { mergeCompany, mergeContact } from '../../scripts/prospecting/crm_merge.mjs';

describe('sync-504-prospects safe merge helpers', () => {
  it('preserves existing company website, industry, and notes while appending Section 504 enrichment', () => {
    const existing = {
      id: 'com_1',
      name: 'Zohteg Home Healthcare',
      website: 'https://zohteg.com',
      industry: 'home-health',
      notes: 'Called once by rep',
      createdAt: '2026-11-09T00:00:00.000Z',
      updatedAt: '2026-11-09T00:00:00.000Z',
    };
    const incoming = {
      id: 'com_new',
      name: 'Zohteg Home Healthcare',
      website: 'https://other.com',
      industry: 'Home Health',
      notes: 'Section 504 Wave 1 (tier-1, tier-2027).',
    };

    const merged = mergeCompany(existing, incoming, '2026-12-04T00:00:00.000Z');
    expect(merged.id).toBe('com_1');
    expect(merged.website).toBe('https://zohteg.com');
    expect(merged.notes).toContain('Called once by rep');
    expect(merged.notes).toContain('Section 504 Wave 1');
  });

  it('never overwrites live contact status, protected tags, or custom titles', () => {
    const existing = {
      id: 'cnt_1',
      name: 'Shane Jackson',
      email: 'shane@zohteg.com',
      phone: '+1 254-350-0386',
      title: 'Administrator & Owner',
      status: 'active',
      tags: ['tag_replied', 'tag_dnc', 'tag_owner'],
      notes: 'Spoke on Nov 12',
      createdAt: '2026-11-09T00:00:00.000Z',
    };
    const incoming = {
      id: 'cnt_new',
      name: 'Shane Jackson',
      email: 'info@zohteg.com',
      phone: '+1 254-350-0000',
      title: 'Practice manager or administrator',
      status: 'prospect',
      tags: ['tag_list504', 'tag_tier1'],
      notes: 'Section 504 Wave 1 (tier-1, tier-2027).',
    };

    const merged = mergeContact(existing, incoming, '2026-12-04T00:00:00.000Z');
    expect(merged.status).toBe('active');
    expect(merged.email).toBe('shane@zohteg.com');
    expect(merged.title).toBe('Administrator & Owner');
    expect(merged.tags).toEqual(['tag_replied', 'tag_dnc', 'tag_owner', 'tag_list504', 'tag_tier1']);
    expect(merged.notes).toContain('Spoke on Nov 12');
    expect(merged.notes).toContain('Section 504 Wave 1');
  });
});
