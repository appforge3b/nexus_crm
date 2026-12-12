import { describe, expect, it } from 'vitest';
import { APPROVAL_LABELS, BATCH_LIMIT, approvalModeOf, newCampaign } from '../../js/campaigns.js';
import { lintEmail } from '../../js/mail-lint.js';
import { lintEmail as serverLint } from '../../server/mail/lint.js';
import { validateCampaign } from '../../js/validation.js';

describe('how a campaign\'s emails are approved', () => {
  it('is one at a time unless a campaign says batches', () => {
    expect(approvalModeOf(newCampaign())).toBe('single');
    expect(approvalModeOf({ approvalMode: 'batch' })).toBe('batch');
    expect(approvalModeOf({ approvalMode: 'weekly' })).toBe('single');
    expect(APPROVAL_LABELS).toEqual({ single: 'One at a time', batch: 'In batches' });
    expect(BATCH_LIMIT).toBe(20);
  });

  it('accepts only the two choices, and campaigns without the field', () => {
    expect(validateCampaign(newCampaign()).ok).toBe(true);
    expect(validateCampaign({ ...newCampaign(), approvalMode: 'batch' }).ok).toBe(true);
    expect(validateCampaign({ ...newCampaign(), approvalMode: 'weekly' }).errors).toEqual([{ field: 'approvalMode', message: 'Emails are approved one at a time or in batches' }]);
  });

  it('checks emails with the same rules in the Queue and on the server', () => {
    expect(serverLint).toBe(lintEmail);
    expect(lintEmail({ subject: 'Hi {firstName}', body: 'Guaranteed results', to: 'a@b.example', settings: { postalAddress: '1 Main St', optOutLine: 'Reply no' } }))
      .toEqual(['Fill in or remove: {firstName}.', 'Remove the word “guaranteed”. We never promise that.']);
  });
});
