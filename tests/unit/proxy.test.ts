import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from '../../proxy';

/** A request header the proxy forwards to the page (NextResponse.next's override headers). */
function forwarded(url: string, headers: Record<string, string> = {}) {
  const response = proxy(new NextRequest(url, { headers }));
  return (name: string) => response.headers.get(`x-middleware-request-${name}`);
}

describe('the proxy forwards the address a menu page was asked for (F12.5 §18.2)', () => {
  it('forwards the path and the query of a dish address', () => {
    const header = forwarded('http://localhost/menu/bulgogi-old?from=home&_rsc=abc');
    expect(header('x-foodz-path')).toBe('/menu/bulgogi-old?from=home');
    expect(header('x-foodz-search')).toBe('?from=home');
  });

  it('forwards no search when there is none', () => {
    const header = forwarded('http://localhost/menu/bulgogi?_rsc=abc');
    expect(header('x-foodz-path')).toBe('/menu/bulgogi');
    expect(header('x-foodz-search')).toBeNull();
  });

  it('never passes on a search header the client sent', () => {
    const forged = { 'x-foodz-search': '?//evil.example', 'x-foodz-path': '/menu/forged' };
    expect(forwarded('http://localhost/menu/bulgogi', forged)('x-foodz-search')).toBeNull();
    expect(forwarded('http://localhost/menu/bulgogi', forged)('x-foodz-path')).toBe(
      '/menu/bulgogi',
    );
    expect(forwarded('http://localhost/cart?x=1', forged)('x-foodz-search')).toBeNull();
  });

  it('forwards the search for dish addresses only', () => {
    expect(forwarded('http://localhost/menu?q=pho')('x-foodz-search')).toBeNull();
    expect(forwarded('http://localhost/account?tab=1')('x-foodz-search')).toBeNull();
  });
});

describe('an address that is not valid percent-encoding (S H6)', () => {
  it('shows the "couldn\'t read that address" page with a 400 and the page headers', () => {
    const response = proxy(new NextRequest('http://localhost/menu/%E0%A4%A'));
    expect(response.status).toBe(400);
    expect(response.headers.get('x-middleware-rewrite')).toBe('http://localhost/bad-request');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toMatch(/'nonce-[^']+'/);
    expect(response.headers.get('x-middleware-request-x-foodz-path')).toBe('/');
  });

  it('leaves readable addresses alone', () => {
    const response = proxy(new NextRequest('http://localhost/menu/%E0%A4%A4'));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-rewrite')).toBeNull();
  });
});
