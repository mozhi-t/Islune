import { describe, expect, it } from 'vitest';
import { canRetry, countdown, isCloneLink, prefix } from './protocol';
import { previewInvitation } from './preview';

describe('sync pairing inputs and states', () => {
  it('uses the same app-only link syntax for camera, image, paste and OS hand-off', () => {
    expect(isCloneLink(prefix + 'ABcd_9-23')).toBe(true);
    for (const text of [
      'https://example.org',
      prefix,
      prefix + 'not/a/token',
      prefix + '?redirect=1',
      prefix + 'not valid',
      prefix + 'A'.repeat(2049),
    ]) {
      expect(isCloneLink(text)).toBe(false);
    }
  });
  it('formats the ten-minute deadline including the last partial second', () => {
    expect([600, 599, 60, 0.3, -1].map(countdown)).toEqual([
      '10:00',
      '09:59',
      '01:00',
      '00:01',
      '00:00',
    ]);
  });
  it('keeps developer invitations separate from live links and resets the timer on regeneration', () => {
    const first = previewInvitation(1, 10_000);
    const second = previewInvitation(2, 38_000);
    expect(first.expiresAt).toBe(610);
    expect(second.expiresAt).toBe(638);
    expect(first.link).not.toBe(second.link);
    expect(isCloneLink(first.link)).toBe(false);
    expect(isCloneLink(second.link)).toBe(false);
  });
  it('keeps a device session available on transient failures only', () => {
    expect(canRetry({ code: 'PAIRING_NETWORK' })).toBe(true);
    expect(canRetry({ code: 'S3_REQUEST_FAILED' })).toBe(true);
    for (const code of [
      'PAIRING_INVALID',
      'PAIRING_EXPIRED',
      'PAIRING_CANCELLED',
      'PAIRING_USED',
    ]) {
      expect(canRetry({ code })).toBe(false);
    }
  });
});
