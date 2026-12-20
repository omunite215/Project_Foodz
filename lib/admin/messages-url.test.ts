import { describe, expect, it } from 'vitest';
import { messageHref, messagesHref, messagesQueryFrom } from './messages-url';

/* The inbox's address (F14 design 2): read leniently, written without the defaults. */

describe('the inbox address', () => {
  it('reads what it knows and defaults the rest', () => {
    expect(messagesQueryFrom({ tab: 'spam', topic: 'allergies', q: '  ana ', page: '3' })).toEqual({
      tab: 'spam',
      topic: 'allergies',
      q: 'ana',
      page: 3,
    });
    expect(messagesQueryFrom({ tab: 'all', topic: 'pizza', page: '-1' })).toEqual({
      tab: 'open',
      topic: null,
      q: '',
      page: 1,
    });
    expect(messagesQueryFrom(new URLSearchParams('tab=mine&page=1001'))).toMatchObject({
      tab: 'mine',
      page: 1,
    });
  });

  it('writes the defaults out, and a message link only for an id', () => {
    expect(messagesHref({ tab: 'open', topic: null, q: '', page: 1 })).toBe('/admin/messages');
    expect(messagesHref({ tab: 'closed', topic: 'order', q: 'S5001', page: 2 })).toBe(
      '/admin/messages?tab=closed&topic=order&q=S5001&page=2',
    );
    expect(messageHref('0193F5A2-1C3D-7E4F-8A9B-0C1D2E3F4A5B')).toBe(
      '/admin/messages/0193f5a2-1c3d-7e4f-8a9b-0c1d2e3f4a5b',
    );
    expect(messageHref('../users')).toBe('/admin/messages');
  });
});
