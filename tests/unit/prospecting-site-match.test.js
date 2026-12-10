import { describe, expect, it } from 'vitest';
import { distinctiveTokens, isDirectorySite, nameAffinity, overclaimedSites, siteName } from '../../scripts/prospecting/site_match.mjs';

describe('telling a provider\'s own website from a directory', () => {
  it('reads the chosen part of a host name', () => {
    expect(siteName('www.apexhh.com')).toBe('apexhh');
    expect(siteName('care.apex-hh.co.uk')).toBe('apex-hh');
    expect(siteName('lhha.org')).toBe('lhha');
  });

  it('knows listing and data sites, without tripping on names that merely contain one', () => {
    for (const host of ['mylivingchoice.com', 'www.care.com', 'nursa.com', 'causeiq.com', 'bloomberg.com', 'medicare.gov', 'health.ny.gov']) {
      expect(isDirectorySite(host), host).toBe(true);
    }
    for (const host of ['apexcare.com', 'caringhandshospice.org', 'tonehhs.com']) expect(isDirectorySite(host), host).toBe(false);
  });

  it('ignores words every provider name shares', () => {
    expect(distinctiveTokens(['Apex Home Health, LLC'])).toEqual(['apex']);
    expect(distinctiveTokens(['Visiting Nurse Association of Home Health Care'])).toEqual([]);
  });

  it('accepts a site whose name or title belongs to the organisation', () => {
    expect(nameAffinity({ host: 'apexhh.com', names: ['APEX HOME HEALTH, LLC'] })).toBe(true);
    expect(nameAffinity({ host: 'tonehhs.com', names: ['TONE HOME HEALTH SERVICES'] })).toBe(true);
    expect(nameAffinity({ host: 'lhha.org', names: ['LAMOILLE HOME HEALTH & HOSPICE', 'Lamoille Home Health Agency'] })).toBe(true);
    expect(nameAffinity({ host: 'ourcare.org', title: 'Welcome to Centric Health | Durant', names: ['CENTRIC HOME HEALTH'] })).toBe(true);
  });

  it('rejects a site with no tie to the organisation\'s name', () => {
    expect(nameAffinity({ host: 'uborahealth.com', title: 'Find home health near you', names: ['PREFERRED CHOICE HOME HEALTH CARE, INC'] })).toBe(false);
    expect(nameAffinity({ host: 'bloomberg.com', title: 'Bloomberg', names: ['ELITE HOME REHAB AND HEALTHCARE CORP'] })).toBe(false);
    expect(nameAffinity({ host: 'somesite.com', names: ['Visiting Nurse Association'] })).toBe(false);
  });

  it('flags sites matched to more than three differently named accounts, but not branches of one organisation', () => {
    const lister = ['Apex', 'Bravo', 'Cedar', 'Delta'].map((n) => ({ url: 'https://lister.com/', name: `${n} Home Health` }));
    const branches = Array.from({ length: 6 }, () => ({ url: 'https://bridgehh.com/', name: 'BRIDGE HOME HEALTH' }));
    expect([...overclaimedSites([...lister, ...branches, { url: 'https://own.com/', name: 'Own Hospice' }, {}])]).toEqual(['https://lister.com/']);
  });
});

describe('short brand names', () => {
  it('accepts a site that is exactly the organisation\'s short name', () => {
    expect(nameAffinity({ host: 'www.3hc.org', names: ['3HC'] })).toBe(true);
    expect(nameAffinity({ host: 'abc.org', names: ['3HC'] })).toBe(false);
  });
});
