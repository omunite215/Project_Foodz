import 'server-only';
import { createTransport, type Transporter } from 'nodemailer';
import { logger } from '@/server/logger';

declare global {
  var foodzMailer: Transporter | undefined;
}

const transporter =
  globalThis.foodzMailer ?? createTransport(process.env.SMTP_URL ?? 'smtp://127.0.0.1:1025');
if (process.env.NODE_ENV !== 'production') globalThis.foodzMailer = transporter;

/**
 * F17 §6.1: the only extra headers an email may carry. `List-Unsubscribe` is exactly one https
 * address on the site's own origin in angle brackets (no mailto: Foodz reads no mail), and
 * `List-Unsubscribe-Post` the RFC 8058 one-click value. Anything else is refused, so no caller
 * can inject a header.
 */
export interface EmailHeaders {
  'List-Unsubscribe'?: string;
  'List-Unsubscribe-Post'?: 'List-Unsubscribe=One-Click';
}

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** F14: where the person's answer goes (the store's contact address). */
  replyTo?: string;
  /**
   * `<logId@domain>` for emails deliverEmail sends, so a report finds its log row; F14's
   * `<contact-reply-{id}@domain>` keeps a retried reply one email in the person's mailbox.
   */
  messageId?: string;
  headers?: EmailHeaders;
}

export interface Sent {
  providerMessageId: string | null;
}

/** The email service refused the message for good (a 5xx reply): retrying won't help. */
export class EmailRefused extends Error {
  constructor(readonly code: number) {
    super('email refused');
    this.name = 'EmailRefused';
  }
}

export function checkEmailHeaders(headers: Record<string, unknown>, siteUrl: string): EmailHeaders {
  const origin = new URL(siteUrl).origin;
  const checked: EmailHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') throw new Error(`email header ${name} is not text`);
    if (name === 'List-Unsubscribe') {
      const match = /^<(https:\/\/[^\s<>,]+)>$/.exec(value);
      if (!match?.[1] || new URL(match[1]).origin !== origin) {
        throw new Error('List-Unsubscribe must be one https address on this site');
      }
      checked['List-Unsubscribe'] = value;
    } else if (name === 'List-Unsubscribe-Post') {
      if (value !== 'List-Unsubscribe=One-Click') throw new Error('bad List-Unsubscribe-Post');
      checked['List-Unsubscribe-Post'] = value;
    } else {
      throw new Error(`email header ${name} is not allowed`);
    }
  }
  return checked;
}

const MESSAGE_ID = /^<(?:contact-reply-)?[0-9a-f-]{36}@[a-z0-9.-]+>$/;

/** The provider's id in the SMTP answer (`250 Ok <id>` and the like), else null. */
export function providerIdFrom(response: unknown): string | null {
  if (typeof response !== 'string') return null;
  const match = /^250[ -](?:Ok |OK )?(?:queued as )?<?([A-Za-z0-9._@-]{6,200})>?/.exec(response);
  return match?.[1] ?? null;
}

const responseCode = (error: unknown): number | null => {
  if (!error || typeof error !== 'object' || !('responseCode' in error)) return null;
  return typeof error.responseCode === 'number' ? error.responseCode : null;
};

export async function sendEmail(email: Email): Promise<Sent> {
  const headers = email.headers
    ? checkEmailHeaders({ ...email.headers }, process.env.NEXT_PUBLIC_SITE_URL ?? '')
    : undefined;
  if (email.messageId !== undefined && !MESSAGE_ID.test(email.messageId)) {
    throw new Error('bad message id');
  }
  try {
    const info: { response?: unknown } = await transporter.sendMail({
      from: process.env.EMAIL_FROM,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
      ...(email.replyTo && { replyTo: email.replyTo }),
      ...(email.messageId && { messageId: email.messageId }),
      ...(headers && { headers: { ...headers } }),
    });
    logger.info({ subject: email.subject }, 'email sent');
    return { providerMessageId: providerIdFrom(info.response) };
  } catch (error) {
    const code = responseCode(error);
    if (code !== null && code >= 500) throw new EmailRefused(code);
    throw error;
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const PAGE_STYLE =
  'margin:0;font-family:Poppins,Arial,sans-serif;background:#fcfcfd;padding:16px;color:#23262f';
const CARD_STYLE =
  'width:100%;max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:24px';
const HEADING_STYLE =
  'font-family:Alice,Georgia,serif;font-weight:400;font-size:28px;line-height:1.2;margin:0 0 16px';
const TEXT_STYLE = 'font-size:16px;line-height:1.5;color:#353945;margin:0 0 24px';
const SMALL_STYLE = 'font-size:14px;line-height:1.5;color:#6b7183;margin:0 0 12px';
// 12 + 20 + 12 = a 44 px tall target.
const BUTTON_STYLE =
  'display:inline-block;background:#03850a;color:#fff;text-decoration:none;padding:12px 24px;line-height:20px;font-size:16px;border-radius:8px;font-weight:500';

function layout(heading: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(heading)}</title></head><body style="${PAGE_STYLE}">
<table role="presentation" style="${CARD_STYLE}"><tr><td>
<h1 style="${HEADING_STYLE}">${escape(heading)}</h1>
${body}
</td></tr></table></body></html>`;
}

/**
 * A plain transactional layout: heading, message, one button, and the same link as text for
 * mail apps that hide buttons. `footer` lines go under the link.
 */
export function actionEmail(options: {
  heading: string;
  message: string;
  action: string;
  url: string;
  footer?: string[];
  /** Small links under the footer lines ("Manage your notifications", "Unsubscribe"). */
  footerLinks?: { label: string; url: string }[];
}) {
  const { heading, message, action, url, footer = [], footerLinks = [] } = options;
  const links = footerLinks.length
    ? `\n<p style="${SMALL_STYLE}">${footerLinks
        .map(
          (link) => `<a href="${escape(link.url)}" style="color:#03850a">${escape(link.label)}</a>`,
        )
        .join(' · ')}</p>`
    : '';
  return {
    text: [
      heading,
      message,
      `${action}: ${url}`,
      ...footer,
      ...footerLinks.map((link) => `${link.label}: ${link.url}`),
    ].join('\n\n'),
    html: layout(
      heading,
      `<p style="${TEXT_STYLE}">${escape(message)}</p>
<p style="margin:0 0 24px"><a href="${escape(url)}" style="${BUTTON_STYLE}">${escape(action)}</a></p>
<p style="${SMALL_STYLE}">If the button doesn't work, copy this link into your browser:</p>
<p style="${SMALL_STYLE};word-break:break-all"><a href="${escape(url)}" style="color:#03850a">${escape(url)}</a></p>
${footer.map((line) => `<p style="${SMALL_STYLE}">${escape(line)}</p>`).join('\n')}${links}`,
    ),
  };
}

const PRE_STYLE =
  'font-size:16px;line-height:1.5;color:#23262f;margin:0 0 24px;white-space:pre-wrap;overflow-wrap:anywhere';
const QUOTE_STYLE =
  'font-size:16px;line-height:1.5;color:#353945;margin:0 0 24px;border-left:3px solid #e6e8ec;padding-left:12px;white-space:pre-wrap';

/**
 * Several paragraphs and one button (F6 design 11), or no button when `action` is left out. A
 * `quote` paragraph is someone else's text, escaped into its own block with a left border; links
 * in it are never made clickable.
 */
export function letterEmail(options: {
  heading: string;
  paragraphs: (string | { quote: string } | { preformatted: string })[];
  action?: string;
  url?: string;
  footer?: string[];
}) {
  const { heading, paragraphs, action, url, footer = [] } = options;
  const plain = paragraphs.map((p) =>
    typeof p === 'string' ? p : 'quote' in p ? p.quote : p.preformatted,
  );
  const link = action && url ? { action, url } : null;
  const button = link
    ? `<p style="margin:0 0 24px"><a href="${escape(link.url)}" style="${BUTTON_STYLE}">${escape(link.action)}</a></p>
<p style="${SMALL_STYLE}">Or paste this link into your browser:</p>
<p style="${SMALL_STYLE};word-break:break-all">${escape(link.url)}</p>
`
    : '';
  return {
    text: [heading, ...plain, ...(link ? [`${link.action}: ${link.url}`] : []), ...footer].join(
      '\n\n',
    ),
    html: layout(
      heading,
      `${paragraphs
        .map((p) =>
          typeof p === 'string'
            ? `<p style="${TEXT_STYLE}">${escape(p)}</p>`
            : 'quote' in p
              ? `<p style="${QUOTE_STYLE}">${escape(p.quote)}</p>`
              : `<p style="${PRE_STYLE}">${escape(p.preformatted)}</p>`,
        )
        .join('\n')}
${button}${footer.map((line) => `<p style="${SMALL_STYLE}">${escape(line)}</p>`).join('\n')}`,
    ),
  };
}

/** A message with no button. */
export function noticeEmail(options: { heading: string; message: string; footer?: string[] }) {
  const { heading, message, footer = [] } = options;
  return {
    text: [heading, message, ...footer].join('\n\n'),
    html: layout(
      heading,
      `<p style="${TEXT_STYLE}">${escape(message)}</p>
${footer.map((line) => `<p style="${SMALL_STYLE}">${escape(line)}</p>`).join('\n')}`,
    ),
  };
}

export interface ReceiptContent {
  heading: string;
  /** The first paragraphs, e.g. "Thanks, Priya. Order 1042 is arriving about 7:35–7:45 pm." */
  intro: string[];
  linesHeading: string;
  /** "2 × Gimbap", its extras and note, and "$25.98". */
  lines: { label: string; details: string[]; amount: string }[];
  /** Under the lines, e.g. "Note for the kitchen: More spicy". */
  afterLines: string[];
  /** Subtotal, promo, delivery, tax, tip. `credit` rows (discounts) are green. */
  rows: { label: string; value: string; credit?: boolean }[];
  total: { label: string; value: string };
  /** "Paid with Visa •••• 4242" or the cash sentence. */
  payment: string;
  deliveryHeading: string;
  /** The address line, then smaller lines (instructions, courier call). */
  delivery: { line: string; notes: string[] };
  action: string;
  url: string;
  footer?: string[];
}

const SUBHEADING_STYLE = 'font-size:16px;font-weight:600;color:#141416;margin:24px 0 8px';
const CELL_STYLE = 'font-size:16px;line-height:1.5;color:#23262f;padding:12px 0;vertical-align:top';
const ROW_STYLE = 'border-top:1px dashed #e6e8ec';
const DETAIL_STYLE = 'font-size:14px;line-height:1.5;color:#6b7183';
const BREAKDOWN_LABEL = 'font-size:14px;line-height:1.5;color:#6b7183;padding:6px 0';
const BREAKDOWN_VALUE =
  'font-size:14px;line-height:1.5;color:#23262f;padding:6px 0;text-align:right;white-space:nowrap';
const TOTAL_TABLE = 'width:100%;background:#f4f5f6;border-radius:8px;margin:12px 0 24px';

/**
 * An order receipt (F4 S11.5, design 6.1): the order's lines and breakdown as tables, the
 * payment, the delivery address, one button and the link as text. Names wrap; amounts don't.
 */
export function receiptEmail(content: ReceiptContent) {
  const lines = content.lines
    .map(
      (line) =>
        `<tr style="${ROW_STYLE}"><td style="${CELL_STYLE};overflow-wrap:anywhere">${escape(line.label)}${line.details
          .map((detail) => `<div style="${DETAIL_STYLE}">${escape(detail)}</div>`)
          .join(
            '',
          )}</td><td style="${CELL_STYLE};text-align:right;white-space:nowrap;padding-left:16px">${escape(line.amount)}</td></tr>`,
    )
    .join('\n');
  const rows = content.rows
    .map(
      (row) =>
        `<tr><td style="${BREAKDOWN_LABEL}">${escape(row.label)}</td><td style="${BREAKDOWN_VALUE}${row.credit ? ';color:#03850a' : ''}">${escape(row.value)}</td></tr>`,
    )
    .join('\n');
  const html = layout(
    content.heading,
    `${content.intro.map((p) => `<p style="${TEXT_STYLE}">${escape(p)}</p>`).join('\n')}
<h2 style="${SUBHEADING_STYLE}">${escape(content.linesHeading)}</h2>
<table role="presentation" style="width:100%;border-collapse:collapse">${lines}</table>
${content.afterLines.map((p) => `<p style="${SMALL_STYLE}">${escape(p)}</p>`).join('\n')}
<table role="presentation" style="width:100%;border-collapse:collapse;margin-top:12px">${rows}</table>
<table role="presentation" style="${TOTAL_TABLE}"><tr><td style="font-size:16px;font-weight:500;padding:8px 12px">${escape(content.total.label)}</td><td style="font-size:20px;font-weight:600;padding:8px 12px;text-align:right;white-space:nowrap">${escape(content.total.value)}</td></tr></table>
<p style="${TEXT_STYLE}">${escape(content.payment)}</p>
<h2 style="${SUBHEADING_STYLE}">${escape(content.deliveryHeading)}</h2>
<p style="${TEXT_STYLE};margin-bottom:8px">${escape(content.delivery.line)}</p>
${content.delivery.notes.map((p) => `<p style="${SMALL_STYLE}">${escape(p)}</p>`).join('\n')}
<p style="margin:24px 0"><a href="${escape(content.url)}" style="${BUTTON_STYLE}">${escape(content.action)}</a></p>
<p style="${SMALL_STYLE}">If the button doesn't work, copy this link into your browser:</p>
<p style="${SMALL_STYLE};word-break:break-all"><a href="${escape(content.url)}" style="color:#03850a">${escape(content.url)}</a></p>
${(content.footer ?? []).map((p) => `<p style="${SMALL_STYLE}">${escape(p)}</p>`).join('\n')}`,
  );

  const text = [
    content.heading,
    content.intro.join('\n\n'),
    [
      content.linesHeading,
      ...content.lines.flatMap((line) => [
        `${line.label} — ${line.amount}`,
        ...line.details.map((detail) => `   ${detail}`),
      ]),
      ...content.afterLines,
    ].join('\n'),
    [
      ...content.rows.map((row) => `${row.label}: ${row.value}`),
      `${content.total.label}: ${content.total.value}`,
    ].join('\n'),
    content.payment,
    [content.deliveryHeading, content.delivery.line, ...content.delivery.notes].join('\n'),
    `${content.action}: ${content.url}`,
    ...(content.footer ?? []),
  ].join('\n\n');
  return { text, html };
}
