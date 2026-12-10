import { describe, expect, it } from 'vitest';
import {
  FINDING_KINDS, aboutCount, cleanFindingKinds, findingSentence, findingsFor, findingsInBody, hasFindingParagraph,
  insertFinding, parseSignals, removeFinding, scannerHref, websiteHref,
} from '../../js/findings.js';
import { lintEmail } from '../../server/mail/lint.js';

const FULL = '12 PDF form(s); accessibility overlay widget; 33 unlabelled inputs; 6 imgs without alt; missing html lang';

describe('reading the site notes', () => {
  it('finds every kind in the import format, in a fixed order', () => {
    expect(parseSignals(FULL).map(({ kind, count }) => [kind, count])).toEqual([
      ['overlay', 0], ['pdf_forms', 12], ['unlabelled_inputs', 33], ['images_without_alt', 6], ['missing_lang', 0],
    ]);
  });

  it('reads the older wording too', () => {
    expect(parseSignals('3 PDF forms linked; 7 images without alt; 2 form fields without labels').map((item) => [item.kind, item.count]))
      .toEqual([['pdf_forms', 3], ['unlabelled_inputs', 2], ['images_without_alt', 7]]);
  });

  it('ignores junk, unknown notes and counts of zero, and never shows them raw', () => {
    expect(parseSignals('')).toEqual([]);
    expect(parseSignals(null)).toEqual([]);
    expect(parseSignals(undefined)).toEqual([]);
    expect(parseSignals(';;  ; ')).toEqual([]);
    expect(parseSignals('slow homepage; <script>alert(1)</script>; 0 unlabelled inputs; PDF form(s)')).toEqual([]);
    const found = parseSignals('weird thing; 4 unlabelled inputs; <b>x</b>');
    expect(found.map((item) => item.kind)).toEqual(['unlabelled_inputs']);
    expect(JSON.stringify(found)).not.toMatch(/weird|<b>/);
  });

  it('keeps one finding per kind, with the larger count', () => {
    expect(parseSignals('2 unlabelled inputs; 9 unlabelled inputs; overlay widget; overlay').map((item) => [item.kind, item.count]))
      .toEqual([['overlay', 0], ['unlabelled_inputs', 9]]);
  });

  it('reads them from the lead’s imported fields', () => {
    expect(findingsFor({ fields: { 'Site signals': 'missing html lang' } }).map((item) => item.kind)).toEqual(['missing_lang']);
    expect(findingsFor({ fields: {} })).toEqual([]);
    expect(findingsFor(null)).toEqual([]);
  });
});

describe('the sentences', () => {
  it('writes small counts exactly and rounds anything above 10 down', () => {
    expect([1, 4, 10, 11, 12, 20, 21, 33, 40, 99, 100, 101, 250].map(aboutCount)).toEqual([
      '1', '4', '10', 'more than 10', 'more than 10', 'more than 10', 'more than 20', 'more than 30', 'more than 30',
      'more than 90', 'more than 90', 'more than 100', 'more than 200',
    ]);
    expect(aboutCount(0)).toBe('');
    expect(aboutCount('x')).toBe('');
  });

  it('gets singular and plural right', () => {
    expect(findingSentence('unlabelled_inputs', 4)).toBe('I noticed 4 fields in the forms on your site have no label, so someone using a screen reader cannot tell what to type in them.');
    expect(findingSentence('unlabelled_inputs', 1)).toBe('I noticed 1 field in the forms on your site has no label, so someone using a screen reader cannot tell what to type in it.');
    expect(findingSentence('images_without_alt', 1)).toMatch(/^I noticed 1 image on your site has no text description, .* what it shows\.$/);
    expect(findingSentence('images_without_alt', 6)).toMatch(/^I noticed 6 images on your site have no text description, .* what they show\.$/);
    expect(findingSentence('pdf_forms', 1)).toMatch(/^I noticed 1 of the forms on your site is a PDF, /);
    expect(findingSentence('pdf_forms', 3)).toMatch(/^I noticed 3 of the forms on your site are PDFs, /);
    expect(findingSentence('unlabelled_inputs', 33)).toMatch(/^I noticed more than 30 fields /);
  });

  it('says nothing for an unknown kind or a counted kind with no count', () => {
    expect(findingSentence('slow_site', 3)).toBe('');
    expect(findingSentence('pdf_forms', 0)).toBe('');
  });

  const every = FINDING_KINDS.flatMap((kind) => [1, 2, 7, 10, 11, 33, 250].map((count) => findingSentence(kind, count)));

  it('passes the email checks: no banned words, no links, nothing left to fill in', () => {
    const settings = { postalAddress: '1 Main St', optOutLine: 'Reply no thanks.' };
    for (const sentence of every) {
      expect(sentence).toBeTruthy();
      const body = `Hi Ann,\n\n${sentence}\n\nThanks,\nSam`;
      expect(lintEmail({ subject: 'Your website', body, to: 'ann@example.com', settings })).toEqual([]);
      expect(sentence).not.toMatch(/https?:|www\.|\{|\}/);
    }
  });

  it('makes no legal claims, threats or dates, and stays short and plain', () => {
    for (const sentence of every) {
      expect(sentence).not.toMatch(/\b(fail|fails|failing|violat\w*|illegal|law|lawsuit|sue|ADA|WCAG|complian\w*|deadline|fine|penalt\w*|must|20\d\d)\b/i);
      expect(sentence).toMatch(/^I noticed /);
      expect(sentence).toMatch(/screen reader/);
      expect(sentence.length).toBeLessThan(200);
      expect(sentence.match(/[.!?]/g)).toHaveLength(1);
    }
  });
});

describe('putting a finding into the email', () => {
  const body = 'Hi Ann,\n\nWe help home health agencies.\n\n\nThanks,\nSam';
  const [first, second] = parseSignals('4 unlabelled inputs; missing html lang');

  it('adds it as its own paragraph after the greeting, once only', () => {
    const once = insertFinding(body, first.sentence);
    expect(once).toBe(`Hi Ann,\n\n${first.sentence}\n\nWe help home health agencies.\n\n\nThanks,\nSam`);
    expect(insertFinding(once, first.sentence)).toBe(once);
    expect(hasFindingParagraph(once, first.sentence)).toBe(true);
  });

  it('puts a second finding after the first', () => {
    const both = insertFinding(insertFinding(body, first.sentence), second.sentence, [first.sentence]);
    expect(both.split('\n\n').slice(1, 3)).toEqual([first.sentence, second.sentence]);
  });

  it('handles a message with no blank lines, a single paragraph, or nothing at all', () => {
    expect(insertFinding('Hi Ann,\nWe help.', first.sentence)).toBe(`Hi Ann,\n\n${first.sentence}\n\nWe help.`);
    expect(insertFinding('Hi Ann,', first.sentence)).toBe(`Hi Ann,\n\n${first.sentence}`);
    expect(insertFinding('', first.sentence)).toBe(first.sentence);
  });

  it('removes exactly that paragraph, giving back the message as it was', () => {
    const both = insertFinding(insertFinding(body, first.sentence), second.sentence, [first.sentence]);
    expect(removeFinding(removeFinding(both, second.sentence), first.sentence)).toBe(body);
    expect(removeFinding(insertFinding('Hi Ann,', first.sentence), first.sentence)).toBe('Hi Ann,');
  });

  it('leaves an edited paragraph alone', () => {
    const edited = insertFinding(body, first.sentence).replace('have no label', 'have no proper label');
    expect(hasFindingParagraph(edited, first.sentence)).toBe(false);
    expect(removeFinding(edited, first.sentence)).toBe(edited);
  });

  it('records only the kinds still in the body word for word', () => {
    const findings = [first, second];
    const both = insertFinding(insertFinding(body, first.sentence), second.sentence, [first.sentence]);
    expect(findingsInBody(both, findings)).toEqual(['unlabelled_inputs', 'missing_lang']);
    expect(findingsInBody(both.replace('wrong pronunciation', 'wrong accent'), findings)).toEqual(['unlabelled_inputs']);
    expect(findingsInBody(body, findings)).toEqual([]);
  });

  it('keeps only known kinds, once each', () => {
    expect(cleanFindingKinds(['missing_lang', 'hack', 'overlay', 'overlay', 3])).toEqual(['overlay', 'missing_lang']);
    expect(cleanFindingKinds('overlay')).toEqual([]);
  });
});

describe('links', () => {
  it('opens the lead’s website', () => {
    expect(websiteHref('acme-health.com')).toBe('https://acme-health.com/');
    expect(websiteHref('http://acme.com/about')).toBe('http://acme.com/about');
    expect(websiteHref('')).toBe('');
    expect(websiteHref('not a site')).toBe('');
    expect(websiteHref('javascript:alert(1)')).toBe('');
  });

  it('fills the scanner link with the site, encoded', () => {
    expect(scannerHref('https://scan.example.com/?url={website}', 'acme.com/a b')).toBe('https://scan.example.com/?url=acme.com%2Fa%20b');
    expect(scannerHref('https://scan.example.com/', 'acme.com')).toBe('https://scan.example.com/');
    expect(scannerHref('', 'acme.com')).toBe('');
    expect(scannerHref('http://scan.example.com/{website}', 'acme.com')).toBe('');
    expect(scannerHref('https://scan.example.com/{website}', '')).toBe('');
  });
});
