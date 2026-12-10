import { describe, expect, it } from 'vitest';
import { accountKey, crawlEntry, websiteEntry } from '../../scripts/prospecting/seed_from_v1.mjs';

describe('seeding from the earlier provider research', () => {
  it('maps CMS ids to the master list keys', () => {
    expect(accountKey('ccn-097056')).toBe('097056');
    expect(accountKey('pac-6204122088')).toBe('pac-6204122088');
    expect(accountKey('')).toBe('');
  });

  it('carries over how a website was confirmed', () => {
    expect(websiteEntry({ website: 'https://a.com/', website_check: 'confirmed by phone' })).toEqual({ url: 'https://a.com/', verified: 'phone', method: 'v1_research' });
    expect(websiteEntry({ website: 'https://a.com/', website_check: 'confirmed by address' }).verified).toBe('address');
    expect(websiteEntry({ website: 'https://a.com/', website_check: 'search only' }).verified).toBe('search only');
  });

  it('turns the written access signals back into counts', () => {
    const entry = crawlEntry({
      website: 'http://a.com/', platform: 'Drupal', email: ' Info@A.com ', contact_source: 'http://a.com/contact', overlay: '',
      access_signals: '39 images without alt text; 4 form fields without labels; no page language; 2 PDF forms linked; overlay widget',
      booking: 'Zocdoc', checked: '2026-11-09',
    });
    expect(entry).toMatchObject({
      https: false, platform: 'Drupal', email: 'info@a.com', email_source_url: 'http://a.com/contact', overlay: 'yes',
      pdf_forms: 2, imgs_no_alt: 39, fields_unlabelled: 4, no_lang: 'yes', vendors: 'Zocdoc', seeded_from: 'v1_research',
    });
  });
});
