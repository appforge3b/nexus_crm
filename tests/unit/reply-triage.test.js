import { describe, expect, it } from 'vitest';
import { triageReply } from '../../server/mail/triage.js';
import { htmlToText, parseAddress, replyText, trimQuoted } from '../../server/mail/body.js';

const b64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

describe('sorting replies', () => {
  const cases = {
    opt_out: [
      'Please remove me from your list.',
      'Unsubscribe',
      'no thanks',
      'No thank you.',
      'Stop emailing me. This is the third time.',
      'Take us off your mailing list please',
      'Do not contact this office again.',
      "Please don't email me again",
      "Please don't call me again.",
      'Do not call this office.',
      'We are not interested, please do not reach out again',
      'Stop calling us.',
      'Never contact me again.',
    ],
    interested: [
      "Hi Puja, yes I'd be interested. What times work for you next week?",
      'Sounds good. Call me at 512-555-0134 after 2pm.',
      "We're interested, can you send me more information?",
      'Happy to chat. I am free Thursday morning.',
      "Let's set up a call.",
      'Sure, call me Tuesday.',
      "Don't hesitate to call me, I'm free after 3.",
    ],
    not_interested: [
      'Not interested.',
      "We're all set, thanks.",
      'We already have a web company that handles this for us.',
      'No thanks, we already work with a vendor.',
      'We will pass on this.',
    ],
    not_now: [
      'Not right now, maybe after the new year.',
      'Can you reach back out in a few months? We are in the middle of a move.',
      'Too busy right now. Follow up in January.',
      'Not a good time for us.',
    ],
    wrong_person: [
      'Dr. Patel is no longer with the practice.',
      "I'm not the right person for this. Try our office manager.",
      'She has retired.',
      'You have the wrong email address.',
    ],
    question: [
      'How much does an audit cost?',
      'Who are you with and how did you get this address?',
      'Is this required for a practice our size?',
    ],
    other: [
      'Thanks.',
      'Received.',
      "I'm interested but not right now, maybe in a few months.",
      "Not interested right now, but we're happy to talk next year.",
      '',
      'Forwarding to our administrator.',
    ],
  };

  for (const [category, texts] of Object.entries(cases)) {
    for (const text of texts) {
      it(`reads “${text || '(empty)'}” as ${category}`, () => {
        expect(triageReply(text)).toBe(category);
      });
    }
  }

  it('never reads “not interested” as interested, with any wording', () => {
    for (const text of ['I am not interested', "We're really not interested at all", 'No longer interested, thank you', 'Never interested.']) {
      expect(triageReply(text)).not.toBe('interested');
    }
  });

  it('puts asking to stop ahead of everything else, even in a long reply', () => {
    expect(triageReply("Sounds interesting but we're all set. Please remove me from your list. Thanks!")).toBe('opt_out');
  });

  it('never reads a request not to call as asking for a call', () => {
    for (const text of ["Don't call me.", 'Please do not phone me', 'No need to call me back']) {
      expect(triageReply(text)).not.toBe('interested');
    }
  });

  it('ignores lines of our own email and footer left in the reply, but still catches the lead asking to stop', () => {
    const optOutLine = 'To opt out reply no thanks';
    const ours = ['Hi Asha,\n\nOne idea for your site.\n\n--\nTo opt out reply no thanks\n1 Main St, Austin, TX 78701', optOutLine, '1 Main St, Austin, TX 78701'];
    expect(triageReply('Sounds good, what times work?\n\nTo opt out reply no thanks', { ours })).toBe('interested');
    expect(triageReply('Sounds good, what times work?\n\n> To opt out reply no thanks\n> 1 Main St, Austin, TX 78701', { ours })).toBe('interested');
    expect(triageReply('Sounds good, what times work?\n\nTo opt out reply no thanks')).toBe('opt_out');
    expect(triageReply('Please opt me out.\n\nTo opt out reply no thanks', { ours })).toBe('opt_out');
    expect(triageReply('no thanks\n\nTo opt out reply no thanks', { ours })).toBe('opt_out');
    expect(triageReply('Unsubscribe me\n\nOne idea for your site.', { ours })).toBe('opt_out');
  });

  it('straightens curly quotes before matching', () => {
    expect(triageReply('We’re all set.')).toBe('not_interested');
  });
});

describe('reading a reply', () => {
  it('drops the quoted email below an “On … wrote:” line and quoted lines', () => {
    const text = 'Yes, Tuesday works.\n\nThanks,\nAsha\n\nOn Tue, Dec 8, 2026 at 9:14 AM Puja <puja@out.example> wrote:\n> Hi Asha,\n> One idea for your site.';
    expect(trimQuoted(text)).toBe('Yes, Tuesday works.\n\nThanks,\nAsha');
  });

  it('handles a wrapped “wrote:” line, Outlook headers and an original-message divider', () => {
    expect(trimQuoted('Call me.\nOn Tue, Dec 8, 2026 at 9:14 AM Puja Rao <puja@out.example>\nwrote:\n> hi')).toBe('Call me.');
    expect(trimQuoted('Not now.\n\nFrom: Puja Rao <puja@out.example>\nSent: Tuesday\nTo: Asha\nSubject: Hi')).toBe('Not now.');
    expect(trimQuoted('Ok\n-----Original Message-----\nHi')).toBe('Ok');
  });

  it('keeps a line that merely starts with “From:” when no mail header follows', () => {
    expect(trimQuoted('From: the front desk. We will call you.')).toBe('From: the front desk. We will call you.');
  });

  it('keeps everything if cutting would leave nothing', () => {
    expect(trimQuoted('> only a quote')).toBe('> only a quote');
  });

  it('prefers the plain text part, falls back to the HTML part as text, then the snippet', () => {
    const multipart = {
      payload: {
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/html', body: { data: b64('<p>Ignored</p>') } },
          { mimeType: 'text/plain', body: { data: b64('Yes — let’s talk.\n\nOn Mon, X wrote:\n> old') } },
        ],
      },
    };
    expect(replyText(multipart)).toBe('Yes — let’s talk.');

    const htmlOnly = { payload: { mimeType: 'multipart/mixed', parts: [{ mimeType: 'multipart/alternative', parts: [
      { mimeType: 'text/html', body: { data: b64('<html><head><style>p{color:red}</style></head><body><p>Call me &amp; my partner</p><div>Thu&nbsp;works<br>Thanks</div><script>alert(1)</script><blockquote>old email</blockquote></body></html>') } },
    ] }] } };
    expect(replyText(htmlOnly)).toBe('Call me & my partner\nThu works\nThanks');

    const attachmentOnly = { snippet: 'See attached', payload: { mimeType: 'multipart/mixed', parts: [{ mimeType: 'text/plain', filename: 'notes.txt', body: { attachmentId: 'a1' } }] } };
    expect(replyText(attachmentOnly)).toBe('See attached');
  });

  it('caps very long replies', () => {
    const long = { payload: { mimeType: 'text/plain', body: { data: b64('a'.repeat(30_000)) } } };
    expect(replyText(long)).toHaveLength(20_000);
  });

  it('turns HTML into text without running or keeping any markup', () => {
    const text = htmlToText('<img src=x onerror=alert(1)>Hi<br/>&lt;b&gt;there&lt;/b&gt; &#65;&#x42;');
    expect(text).toBe('Hi\n<b>there</b> AB');
  });

  it('splits a From header into name and address', () => {
    expect(parseAddress('"Asha Rao" <Asha@Acme.example>')).toEqual({ name: 'Asha Rao', email: 'asha@acme.example' });
    expect(parseAddress('asha@acme.example')).toEqual({ name: '', email: 'asha@acme.example' });
  });
});
