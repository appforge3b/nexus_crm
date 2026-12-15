import { describe, expect, it } from 'vitest';
import { cleanSignature, lintEmail, signatureProblems, signedProblems, withFooter, withSignature } from '../../js/mail-lint.js';
import { suggestedAnswer } from '../../js/outreach-replies.js';

const settings = { postalAddress: '1 Main St, Austin, TX 78701', optOutLine: 'Reply "no thanks" and I will not write again.' };
const SIGN = 'Puja Sharma\nGrowth Lead, Snilld AI\n+1 555 0100';

describe('a mailbox signature', () => {
  it('is saved as plain text without stray spaces or blank lines at the ends', () => {
    expect(cleanSignature('\r\n  Puja Sharma   \r\nGrowth Lead  \r\n\r\n')).toBe('Puja Sharma\nGrowth Lead');
    expect(cleanSignature(null)).toBe('');
  });

  it('goes under the text, or where {signature} is, and above the footer', () => {
    expect(withSignature('Hi Asha,\n\nOne idea.\n\n', SIGN)).toBe(`Hi Asha,\n\nOne idea.\n\n${SIGN}`);
    expect(withSignature('Hi Asha,\n\n{signature}\n\nP.S. One more thing.', SIGN)).toBe(`Hi Asha,\n\n${SIGN}\n\nP.S. One more thing.`);
    expect(withFooter(withSignature('Hi Asha,', SIGN), settings)).toBe(`Hi Asha,\n\n${SIGN}\n\n--\n${settings.optOutLine}\n${settings.postalAddress}`);
  });

  it('leaves the text as it is without a signature, and takes out a {signature} with nothing to put there', () => {
    expect(withSignature('Hi Asha,\n\nOne idea.', '')).toBe('Hi Asha,\n\nOne idea.');
    expect(withSignature('Hi Asha,\n\nOne idea.\n\n{signature}\n', '  ')).toBe('Hi Asha,\n\nOne idea.');
  });

  it('follows the same rules as an email', () => {
    expect(signatureProblems(SIGN)).toEqual([]);
    expect(signatureProblems('')).toEqual([]);
    expect(signatureProblems('x'.repeat(501))).toEqual(['Keep the signature under 500 characters.']);
    expect(signatureProblems('a\nb\nc\nd\ne\nf\ng\nh\ni')).toEqual(['Keep the signature to 8 lines or fewer.']);
    expect(signatureProblems('<img src="https://x.example/wave.gif">')).toContain('Use plain text only, with no HTML. Images and animations cannot be used.');
    expect(signatureProblems('{myName}')).toEqual(['A signature cannot hold {placeholders}. Write the words out.']);
    expect(signatureProblems('Certified partner')).toEqual(['Remove the word “certified”. We never promise that.']);
    expect(signatureProblems('https://a.example\nhttps://b.example')).toEqual(['Use one link at most (this has 2).']);
  });

  it('is not an unfilled field while the email is being written, and says when it is the cause of a problem', () => {
    const base = { subject: 'A question', to: 'asha@acme.example', settings };
    expect(lintEmail({ ...base, body: 'Hi Asha,\n\n{signature}' })).toEqual([]);
    const body = 'Hi Asha, see https://example.org';
    const signed = withSignature(body, 'Puja\nhttps://snilld.example');
    const problems = signedProblems(lintEmail({ ...base, body: signed }), lintEmail({ ...base, body }), { email: 'puja@out.example' });
    expect(problems).toEqual(['Use one link at most (this has 2). This comes from the signature of puja@out.example.']);
  });

  it('takes the name out of a suggested answer when the signature adds it', () => {
    expect(suggestedAnswer('question', { leadName: 'Asha Rao', myName: 'Puja' })).toMatch(/Best regards,\nPuja$/);
    expect(suggestedAnswer('question', { leadName: 'Asha Rao', myName: 'Puja', signed: true })).toMatch(/Best regards,$/);
  });
});
