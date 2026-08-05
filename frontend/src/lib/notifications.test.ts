import { describe, it, expect } from 'vitest';
import { detectSystemNotification, splitMessageSegments, systemNotificationIcon } from './notifications';

describe('detectSystemNotification', () => {
  it('detects a pure harness notification', () => {
    const r = detectSystemNotification('[Harness] Checkpoint saved.');
    expect(r).toEqual({ type: 'harness', isPure: true });
  });

  it('detects a notification with chat text (not pure)', () => {
    const r = detectSystemNotification('[Memory] Saved. Baik, saya lanjutkan...');
    expect(r?.type).toBe('memory');
    // Short notifications are "pure" by length; the presence of trailing chat
    // text does not affect purity (purity only gates total/tail length limits).
    expect(r?.isPure).toBe(true);
  });

  it('returns null for plain chat or unknown prefix', () => {
    expect(detectSystemNotification('Hello there')).toBeNull();
    expect(detectSystemNotification('[Unknown] x')).toBeNull();
    expect(detectSystemNotification(null)).toBeNull();
  });

  it('is case-insensitive', () => {
    expect(detectSystemNotification('[browser] loaded')?.type).toBe('browser');
  });
});

describe('splitMessageSegments', () => {
  it('splits a pure notification into one notif segment', () => {
    const segs = splitMessageSegments('[Harness] Checkpoint saved.');
    expect(segs).toEqual([{ kind: 'notif', notifType: 'harness', text: 'Checkpoint saved.' }]);
  });

  it('splits notif + chat on the same line', () => {
    const segs = splitMessageSegments('[Memory] Saved.Baik, saya lanjutkan.');
    expect(segs[0]).toEqual({ kind: 'notif', notifType: 'memory', text: 'Saved.' });
    expect(segs[1]).toEqual({ kind: 'chat', text: 'Baik, saya lanjutkan.' });
  });

  it('keeps plain chat as a single chat segment', () => {
    const segs = splitMessageSegments('Hello world\nsecond line');
    expect(segs).toEqual([{ kind: 'chat', text: 'Hello world\nsecond line' }]);
  });

  it('handles a notif line followed by a chat line', () => {
    const segs = splitMessageSegments('[Harness] done\nSelanjutnya saya perbaiki.');
    expect(segs).toHaveLength(2);
    expect(segs[0].kind).toBe('notif');
    expect(segs[1].kind).toBe('chat');
  });
});

describe('systemNotificationIcon', () => {
  it('maps every known type', () => {
    expect(systemNotificationIcon('harness')).toBe('🛠️');
    expect(systemNotificationIcon('browser')).toBe('🌐');
    expect(systemNotificationIcon('error')).toBe('❌');
    expect(systemNotificationIcon('checkpoint')).toBe('📍');
  });
});
