import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Help pages (served at /help) are for people who are not technical, so every button name in them must be one
 * they can find on screen. These checks catch a guide that has drifted from the app.
 */
const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const pages = readdirSync(resolve('help')).filter((name) => name.endsWith('.html'));
const read = (name) => readFileSync(resolve('help', name), 'utf8');
const appText = [
  readFileSync(resolve('index.html'), 'utf8'),
  ...readdirSync(resolve('js')).filter((name) => name.endsWith('.js')).map((name) => readFileSync(resolve('js', name), 'utf8')),
].join('\n');
/** Labels that are on Google's screens, not ours, or that the app builds around a phone number. */
const NOT_OURS = new Set(['Advanced', 'Go to NEXUS CRM (unsafe)', 'Call …']);
const decode = (text) => text.replace(/&rarr;/g, '→').replace(/&amp;/g, '&').replace(/&hellip;/g, '…');

describe('the Help pages', () => {
  it('are copied into every build, so /help is served on the app address', () => {
    expect(pkg.scripts.build).toContain('cp -r help dist/');
    expect(pages).toEqual(expect.arrayContaining(['index.html', 'sales-rep.html']));
  });

  it.each(pages)('%s names only buttons and tabs that exist in the app', (name) => {
    const labels = [...read(name).matchAll(/<span class="ui">([^<]+)<\/span>/g)].map((match) => decode(match[1]));
    expect(labels.length).toBeGreaterThan(0);
    const missing = [...new Set(labels)].filter((label) => !NOT_OURS.has(label) && !appText.includes(label));
    expect(missing).toEqual([]);
  });

  it.each(pages)('%s shows pictures that exist, each with a description for people who cannot see it', (name) => {
    for (const [, src, alt] of read(name).matchAll(/<img src="\/help\/([^"]+)" alt="([^"]*)"/g)) {
      expect(existsSync(resolve('help', src)), src).toBe(true);
      expect(alt.length, src).toBeGreaterThan(80);
    }
    expect(read(name)).not.toMatch(/<img(?![^>]*alt=")/);
  });

  it('has pictures that stand alone, so they can be copied into other documentation', () => {
    for (const name of readdirSync(resolve('help/diagrams'))) {
      const svg = readFileSync(resolve('help/diagrams', name), 'utf8');
      expect(svg, name).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg, name).toMatch(/<title id="t">[^<]+<\/title>/);
      expect(svg, name).toMatch(/<desc id="d">[^<]{60,}<\/desc>/);
      // Every tag is closed: a broken drawing shows as nothing at all.
      expect((svg.match(/<text\b/g) || []).length, name).toBe((svg.match(/<\/text>/g) || []).length);
    }
  });

  it.each(pages)('%s keeps to the plain-wording rules', (name) => {
    const text = read(name);
    expect(text).not.toContain('—');
    expect(text).not.toMatch(/\b(OAuth|cron|D1|API|server)\b/);
  });
});
