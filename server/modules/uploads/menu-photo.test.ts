import { describe, expect, it } from 'vitest';
import {
  cleanupCutoffs,
  croppable,
  isSoft,
  MENU_PHOTO_KEEP_MS,
  MENU_UPLOAD_FRESH_MS,
  menuPhotoSize,
  menuSourceKey,
} from './menu-photo';

describe('menuPhotoSize', () => {
  it.each([
    [599, 900, 'too-small'],
    [900, 599, 'too-small'],
    [600, 900, 'soft'],
    [831, 1200, 'soft'],
    [1200, 831, 'soft'],
    [832, 1200, 'sharp'],
    [2000, 2000, 'sharp'],
  ] as const)('reads %d × %d as %s', (width, height, size) => {
    expect(menuPhotoSize(width, height)).toBe(size);
  });

  it('calls only the middle band soft', () => {
    expect(isSoft(700, 700)).toBe(true);
    expect(isSoft(500, 500)).toBe(false);
    expect(isSoft(900, 900)).toBe(false);
  });
});

describe('menuSourceKey', () => {
  it('keeps photos with a background apart from the public menu images', () => {
    expect(menuSourceKey('0193f0a0-0000-7000-8000-000000000001')).toBe(
      'menu-image-source/0193f0a0-0000-7000-8000-000000000001.webp',
    );
  });
});

describe('croppable', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const source = {
    ownerId: 'taylor',
    purpose: 'MENU_IMAGE',
    status: 'NOT_CUT_OUT',
    createdAt: new Date(now.getTime() - 60_000),
  };

  it('takes the owner’s fresh photo with a background', () => {
    expect(croppable(source, 'taylor', now)).toBe(true);
  });

  it('refuses someone else’s photo, another purpose, any other state and nothing at all', () => {
    expect(croppable(source, 'robin', now)).toBe(false);
    expect(croppable({ ...source, purpose: 'BANNER' }, 'taylor', now)).toBe(false);
    for (const status of ['READY', 'PENDING', 'REJECTED', 'DELETED']) {
      expect(croppable({ ...source, status }, 'taylor', now)).toBe(false);
    }
    expect(croppable(null, 'taylor', now)).toBe(false);
  });

  it('refuses a source from 24 hours ago or earlier', () => {
    const at = (ms: number) => ({ ...source, createdAt: new Date(now.getTime() - ms) });
    expect(croppable(at(MENU_UPLOAD_FRESH_MS - 1), 'taylor', now)).toBe(true);
    expect(croppable(at(MENU_UPLOAD_FRESH_MS), 'taylor', now)).toBe(false);
  });
});

describe('cleanupCutoffs', () => {
  it('keeps removed photos 30 days and unattached uploads a day', () => {
    const now = new Date('2026-12-08T08:50:00Z');
    expect(cleanupCutoffs(now)).toEqual({
      removedBefore: new Date(now.getTime() - MENU_PHOTO_KEEP_MS),
      uploadedBefore: new Date('2026-12-07T08:50:00Z'),
    });
    expect(cleanupCutoffs(now).removedBefore.toISOString()).toBe('2026-11-08T08:50:00.000Z');
  });
});
