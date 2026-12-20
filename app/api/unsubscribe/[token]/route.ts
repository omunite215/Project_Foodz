import { unsubscribe } from '@/server/modules/notifications/unsubscribe';
import { publicRoute } from '@/server/route';

/*
 * F17 §7.4: the address in an email's List-Unsubscribe header (RFC 8058). A mail app's own
 * Unsubscribe button POSTs `List-Unsubscribe=One-Click` here: the list goes off at once, with
 * no sign-in, no cookie and no page, and the answer is 200 whether it was on or already off.
 * A GET (someone opening the address) goes to the page, which never changes anything itself.
 */

const MAX_BODY_BYTES = 1024;
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data'];

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

/** True when the body is a form saying `List-Unsubscribe=One-Click`. */
async function asksOneClick(request: Request, body: string): Promise<boolean> {
  const type = request.headers.get('content-type') ?? '';
  if (!FORM_TYPES.some((form) => type.toLowerCase().startsWith(form))) return false;
  try {
    const form = await new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    }).formData();
    return form.get('List-Unsubscribe') === 'One-Click';
  } catch {
    return false;
  }
}

const handler = publicRoute({
  name: 'unsubscribe.one-click',
  methods: ['GET', 'POST'],
  maxBodyBytes: MAX_BODY_BYTES,
  handler: async (request, { network, params, body }) => {
    const token = params.token ?? '';
    if (request.method === 'GET') {
      return new Response(null, {
        status: 303,
        headers: { location: `/unsubscribe/${encodeURIComponent(token)}` },
      });
    }
    if (!(await asksOneClick(request, body))) return text(400, 'Refused.');
    const result = await unsubscribe(token, network, 'one-click');
    return result.state === 'bad' ? text(400, 'Refused.') : text(200, 'Done.');
  },
});

export { handler as GET, handler as POST, handler as PUT, handler as DELETE, handler as PATCH };
