import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderBootScreen } from '../../js/cloud-views.js';

const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const privacy = readFileSync(resolve('privacy.html'), 'utf8');
const terms = readFileSync(resolve('terms.html'), 'utf8');

describe('the privacy policy and terms pages (needed for Google sign-in and Gmail access)', () => {
  it('are copied into every build, so /privacy and /terms are served on the app address', () => {
    expect(pkg.scripts.build).toContain('cp index.html privacy.html terms.html dist/');
    expect(pkg.scripts['build:scrm']).toMatch(/^npm run build && /);
  });

  it('are linked from the sign-in screen', () => {
    const html = renderBootScreen('signin', {});
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
  });

  it('carry Google\'s Limited Use statement and name both Gmail permissions', () => {
    expect(privacy).toContain('will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements');
    expect(privacy).toContain('gmail.send');
    expect(privacy).toContain('gmail.readonly');
  });

  it('link to each other and use the plain-wording rules', () => {
    expect(privacy).toContain('href="/terms"');
    expect(terms).toContain('href="/privacy"');
    for (const page of [privacy, terms]) {
      expect(page).not.toMatch(/—/);
      expect(page).not.toMatch(/\b(compliant|certified|guaranteed|lawsuit-proof)\b/i);
      expect(page).not.toMatch(/\[(BUSINESS NAME|CONTACT EMAIL|DATE)\]/);
      expect(page).toContain('Snilld AI Pvt Ltd');
    }
  });
});
