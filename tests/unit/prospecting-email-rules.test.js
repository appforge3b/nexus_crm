import { describe, expect, it } from 'vitest';
import {
  classifyEmail,
  dropSharedEmails,
  emailCandidates,
  isAcceptableEmail,
  pickEmail,
  readiness,
} from '../../scripts/prospecting/email_rules.mjs';

describe('prospecting email rules', () => {
  it('keeps own-domain and webmail addresses and rejects third parties and page furniture', () => {
    expect(isAcceptableEmail('Info@SignatureHealth.net', 'signaturehealth.net')).toBe(true);
    expect(isAcceptableEmail('intake@mail.signaturehealth.net', 'signaturehealth.net')).toBe(true);
    expect(isAcceptableEmail('owner.agency@gmail.com', 'signaturehealth.net')).toBe(true);
    expect(isAcceptableEmail('support@denverwebsitedesigns.com', 'denverhospice.org')).toBe(false);
    expect(isAcceptableEmail('info1@addus.com', 'hospiceofvirginia.com')).toBe(false);
    expect(isAcceptableEmail('v@build.version', 'somehospice.org')).toBe(false);
    expect(isAcceptableEmail('jonpinhorn.typedesign@gmail.com', 'somehospice.org')).toBe(false);
    expect(isAcceptableEmail('logo@2x.png', '2x.png')).toBe(false);
    expect(isAcceptableEmail('not an email', 'x.com')).toBe(false);
  });

  it('classifies shared inboxes, webmail and named people', () => {
    expect(classifyEmail('info@agency.com')).toBe('role');
    expect(classifyEmail('Contact.Us@agency.com')).toBe('role');
    expect(classifyEmail('info1@agency.com')).toBe('role');
    expect(classifyEmail('karie.spell@agency.com')).toBe('named');
    expect(classifyEmail('kspell@gmail.com')).toBe('webmail');
    expect(classifyEmail('')).toBe('');
  });

  it('prefers a named own-domain address, then a shared inbox, then webmail', () => {
    const all = ['designer@agencybuilder.io', 'owner@gmail.com', 'info@agency.com', 'karie@agency.com'];
    expect(pickEmail(all, 'agency.com')).toBe('karie@agency.com');
    expect(pickEmail(all.slice(0, 3), 'agency.com')).toBe('info@agency.com');
    expect(pickEmail(all.slice(0, 2), 'agency.com')).toBe('owner@gmail.com');
    expect(pickEmail(all.slice(0, 1), 'agency.com')).toBe('');
  });

  it('reads addresses from mailto links and visible text, not from scripts, styles or comments', () => {
    const html = `
      <style>/* Font by impallari@gmail.com */</style>
      <script>var build = "v@build.version"; var dev = "dev@agency.com";</script>
      <!-- maintained by hidden@agency.com -->
      <a href="mailto:Intake%40agency.com?subject=Hi">Email us</a>
      <p>Or write to office@agency.com.</p>`;
    expect(emailCandidates(html).map((e) => e.toLowerCase())).toEqual(['intake@agency.com', 'office@agency.com']);
  });

  it('drops an address that appears on more than one website', () => {
    const rows = [
      { domain: 'a.com', published_email: 'info@vendor-shared.com' },
      { domain: 'b.com', published_email: 'info@vendor-shared.com' },
      { domain: 'c.com', published_email: 'info@c.com' },
      { domain: 'd.com', published_email: '' },
    ];
    expect(dropSharedEmails(rows)).toBe(2);
    expect(rows.map((row) => row.published_email)).toEqual(['', '', 'info@c.com', '']);
  });

  it('decides whether a rep may email an account yet, and says what research is missing', () => {
    const ok = { sizeTier: 'tier-2027', email: 'info@agency.com', emailKind: 'role', mxOk: '', personName: 'Karie Spell', websiteVerifiedBy: 'phone' };
    expect(readiness(ok)).toEqual({ status: 'sendable', needs: [] });
    expect(readiness({ ...ok, sizeTier: 'tier-2028' })).toEqual({ status: 'nurture', needs: [] });
    expect(readiness({ ...ok, email: 'owner@gmail.com', emailKind: 'webmail' })).toEqual({ status: 'research', needs: ['better-email'] });
    expect(readiness({ ...ok, mxOk: 'no' })).toEqual({ status: 'research', needs: ['working-email'] });
    expect(readiness({ ...ok, email: '', emailKind: '', personName: '', websiteVerifiedBy: 'search only' }))
      .toEqual({ status: 'research', needs: ['website-check', 'email', 'person'] });
  });
});
