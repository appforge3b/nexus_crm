import { describe, expect, it } from 'vitest';
import { onSendToList, parseSendTo } from '../../js/send-to.js';
import { mailIsLive, mailMayGo, sendToLabel, stagingSends } from '../../server/app-env.js';
import { listOfAddresses, stagingMailLine } from '../../js/boot.js';

const staging = (list, extra = {}) => ({ APP_ENV: 'staging', STAGING_SEND_TO: list, ...extra });

describe('the staging allow-list', () => {
  it('matches listed addresses exactly, any case, and their plus-addresses', () => {
    expect(onSendToList('puja@getnext.website', 'puja@getnext.website')).toBe(true);
    expect(onSendToList('puja@getnext.website', 'PUJA@GetNext.Website')).toBe(true);
    expect(onSendToList('puja@getnext.website', 'puja+lead0042@getnext.website')).toBe(true);
    expect(onSendToList('puja@getnext.website', 'ravi@getnext.website')).toBe(false);
  });

  it('matches every address on a listed domain, plus-addresses too, but not its subdomains', () => {
    expect(onSendToList('getnext.website', 'name+lead0001@getnext.website')).toBe(true);
    expect(onSendToList('getnext.website', 'anyone@getnext.website')).toBe(true);
    expect(onSendToList('getnext.website', 'name@mail.getnext.website')).toBe(false);
    expect(onSendToList('getnext.website, mail.getnext.website', 'name@mail.getnext.website')).toBe(true);
    expect(onSendToList('getnext.website', 'name@getnext.website.evil.example')).toBe(false);
    expect(onSendToList('getnext.website', 'name@notgetnext.website')).toBe(false);
  });

  it('ignores malformed, wildcard and over-wide entries instead of widening the list', () => {
    expect(parseSendTo('*, *.website, com, website, , gmail.com, bob@gmail.com, not an address, @getnext.website, getnext.website').domains).toEqual(new Set(['getnext.website']));
    expect(parseSendTo('*, com, gmail.com').rejected).toEqual(['*', 'com', 'gmail.com']);
    expect(onSendToList('*', 'anyone@anywhere.example')).toBe(false);
    expect(onSendToList('com', 'anyone@anywhere.com')).toBe(false);
    expect(onSendToList('gmail.com', 'someone@gmail.com')).toBe(false);
    expect(onSendToList('getnext.website', 'not-an-address')).toBe(false);
  });

  it('sends nothing on staging with an empty or missing list, as before', () => {
    expect(mailMayGo(staging(''), 'puja@getnext.website')).toBe(false);
    expect(mailMayGo({ APP_ENV: 'staging', MAIL_MODE: 'live' }, 'puja@getnext.website')).toBe(false);
    expect(stagingSends(staging(' , '))).toBe(false);
  });

  it('decides each email on staging by the list, whatever MAIL_MODE says', () => {
    expect(mailMayGo(staging('getnext.website'), 'name+lead0007@getnext.website')).toBe(true);
    expect(mailMayGo(staging('getnext.website'), 'owner@real-dentist.example')).toBe(false);
    expect(mailMayGo(staging('getnext.website', { MAIL_MODE: 'live' }), 'owner@real-dentist.example')).toBe(false);
    // Who-may-do-what still reads staging as test mode.
    expect(mailIsLive(staging('getnext.website', { MAIL_MODE: 'live' }))).toBe(false);
    expect(sendToLabel(staging('getnext.website, test@other.example'))).toEqual(['getnext.website', 'test@other.example']);
  });

  it('leaves production exactly as before, even if STAGING_SEND_TO is set there by mistake', () => {
    expect(mailMayGo({ MAIL_MODE: 'live', STAGING_SEND_TO: 'getnext.website' }, 'owner@real-dentist.example')).toBe(true);
    expect(mailMayGo({ MAIL_MODE: 'dry-run', STAGING_SEND_TO: 'getnext.website' }, 'name@getnext.website')).toBe(false);
    expect(mailMayGo({}, 'name@getnext.website')).toBe(false);
    expect(sendToLabel({ STAGING_SEND_TO: 'getnext.website' })).toEqual([]);
  });

  it('says what staging does with email in the banner', () => {
    expect(stagingMailLine(['getnext.website'])).toBe('Staging: test data. Email is only really sent to getnext.website addresses.');
    expect(stagingMailLine([])).toBe('Staging: test data, nothing is sent');
    expect(listOfAddresses(['a.example', 'b.example', 'c@d.example'])).toBe('a.example, b.example and c@d.example');
  });
});
