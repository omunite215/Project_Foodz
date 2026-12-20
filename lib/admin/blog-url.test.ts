import { describe, expect, it } from 'vitest';
import { blogHref, blogQueryFrom } from './blog-url';

describe('the blog list address', () => {
  it('reads leniently and writes back without the defaults', () => {
    const query = blogQueryFrom({ tab: 'nope', page: '-3', tag: 'x', q: '  kimchi ' });
    expect(query).toEqual({ tab: 'all', q: 'kimchi', tag: null, page: 1 });
    expect(blogHref(query)).toBe('/admin/blog?q=kimchi');
    const tag = '0193f0a0-0000-7000-8000-000000000001';
    expect(blogHref(blogQueryFrom(new URLSearchParams(`tab=draft&page=2&tag=${tag}`)))).toBe(
      `/admin/blog?tab=draft&tag=${tag}&page=2`,
    );
  });
});
