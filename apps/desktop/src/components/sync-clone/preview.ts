import type { Invitation } from './protocol';

// Keep the QR density close to a real invitation, outside the live /v1/ route.
export const previewCode = '16014855';
export function previewInvitation(sequence = 1, now = Date.now()): Invitation {
  return {
    id: 'preview-' + sequence,
    expiresAt: Math.floor(now / 1000) + 600,
    link:
      'islune://sync/clone/preview/' + sequence + '/' + 'ISLUNE_DEMO_ONLY_0123456789'.repeat(21),
  };
}
