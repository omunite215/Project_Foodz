import { z } from 'zod';
import { CREDIT_SOURCES } from '../photo-credit';
import { parsePhone } from '../phone';

/*
 * The two site texts (F15 C §3.6, §3.8): their values, the save's hard caps and the publish
 * checks. Saves are permissive (a half-typed phone is kept as typed); publish refuses what isn't
 * ready. Pure, so the forms show the same words on blur that the server answers with.
 */

const CONTROL = /\p{Cc}/gu;
const FORMAT = /\p{Cf}/gu;

/** NFC, control characters (line breaks too) become a space, runs of spaces collapse, trimmed. */
export const cleanSiteLine = (raw: string) =>
  raw
    .normalize('NFC')
    .replace(CONTROL, ' ')
    .replace(FORMAT, (char) => (char === '‌' || char === '‍' ? char : ''))
    .replace(/ {2,}/g, ' ')
    .trim();

const length = (value: string) => Array.from(value).length;

/** A plain line kept on save up to twice its publish maximum, so a long paste is flagged, not lost. */
const line = (max: number) =>
  z
    .string()
    .max(max * 8)
    .transform(cleanSiteLine)
    .pipe(z.string().max(max * 2));

export const CONTACT_LIMITS = {
  contactLine: { min: 40, max: 160 },
  hoursNote: { max: 120 },
  footerLine: { min: 20, max: 120 },
} as const;

export const SEARCH_LIMITS = {
  homeTitle: { min: 10, max: 60 },
  description: { min: 50, max: 160 },
  alt: { max: 150 },
  author: { max: 80 },
} as const;

export const contactValues = z
  .object({
    phone: z
      .string()
      .max(32)
      .transform((value) => value.trim()),
    email: z
      .string()
      .max(254)
      .transform((value) => value.trim().toLowerCase()),
    contactLine: line(CONTACT_LIMITS.contactLine.max),
    hoursNote: line(CONTACT_LIMITS.hoursNote.max)
      .nullable()
      .transform((value) => (value ? value : null)),
    footerLine: line(CONTACT_LIMITS.footerLine.max),
  })
  .strict();
export type ContactValues = z.output<typeof contactValues>;

export const sharingCredit = z
  .object({
    source: z.enum(CREDIT_SOURCES),
    author: line(SEARCH_LIMITS.author.max),
  })
  .strict();

export const sharingPicture = z
  .object({
    uploadId: z.uuid(),
    alt: line(SEARCH_LIMITS.alt.max),
    credit: sharingCredit.nullable(),
  })
  .strict();

export const searchValues = z
  .object({
    homeTitle: line(SEARCH_LIMITS.homeTitle.max),
    description: line(SEARCH_LIMITS.description.max),
    picture: sharingPicture.nullable(),
  })
  .strict();
export type SearchValues = z.output<typeof searchValues>;

// ------------------------------------------------------------------ checks

export type SiteTextCheckCode =
  | 'FIELD_REQUIRED'
  | 'FIELD_TOO_SHORT'
  | 'FIELD_TOO_LONG'
  | 'PHONE_INVALID'
  | 'EMAIL_INVALID'
  | 'PICTURE_DESCRIPTION_REQUIRED'
  | 'PICTURE_CREDIT_REQUIRED'
  | 'NO_SHARING_PICTURE';

export interface SiteTextCheck {
  code: SiteTextCheckCode;
  level: 'stop' | 'warning';
  field: string;
  words: string;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const PHONE_WORDS = 'Enter a US phone number, like (617) 555-0142.';
export const EMAIL_WORDS = 'Enter an email address, like hello@foodz.example.';

/** E.164 for a US number, or null. */
export function usPhone(raw: string): string | null {
  const parsed = parsePhone(raw, 'US');
  return parsed && parsed.country === 'US' && /^\+1[2-9][0-9]{9}$/.test(parsed.e164)
    ? parsed.e164
    : null;
}

export const validEmail = (raw: string) => {
  const value = raw.trim().toLowerCase();
  return value.length <= 254 && EMAIL.test(value) && z.email().safeParse(value).success;
};

function bounds(
  field: string,
  value: string,
  limits: { min?: number; max: number },
  names: { missing: string; label: string },
): SiteTextCheck[] {
  const size = length(value);
  if (size === 0) return [{ code: 'FIELD_REQUIRED', level: 'stop', field, words: names.missing }];
  if (limits.min && size < limits.min) {
    return [
      {
        code: 'FIELD_TOO_SHORT',
        level: 'stop',
        field,
        words: `${names.label} needs at least ${limits.min} characters.`,
      },
    ];
  }
  if (size > limits.max) {
    return [
      {
        code: 'FIELD_TOO_LONG',
        level: 'stop',
        field,
        words: `Keep ${names.label.toLowerCase()} to ${limits.max} characters.`,
      },
    ];
  }
  return [];
}

export function contactChecks(values: ContactValues): SiteTextCheck[] {
  const checks: SiteTextCheck[] = [];
  if (!usPhone(values.phone)) {
    checks.push({ code: 'PHONE_INVALID', level: 'stop', field: 'phone', words: PHONE_WORDS });
  }
  if (!validEmail(values.email)) {
    checks.push({ code: 'EMAIL_INVALID', level: 'stop', field: 'email', words: EMAIL_WORDS });
  }
  checks.push(
    ...bounds('contactLine', values.contactLine, CONTACT_LIMITS.contactLine, {
      missing: 'The contact page needs a line.',
      label: 'The contact line',
    }),
  );
  if (values.hoursNote && length(values.hoursNote) > CONTACT_LIMITS.hoursNote.max) {
    checks.push({
      code: 'FIELD_TOO_LONG',
      level: 'stop',
      field: 'hoursNote',
      words: `Keep the hours note to ${CONTACT_LIMITS.hoursNote.max} characters.`,
    });
  }
  checks.push(
    ...bounds('footerLine', values.footerLine, CONTACT_LIMITS.footerLine, {
      missing: 'The footer needs a line.',
      label: 'The footer line',
    }),
  );
  return checks;
}

export function searchChecks(values: SearchValues): SiteTextCheck[] {
  const checks: SiteTextCheck[] = [
    ...bounds('homeTitle', values.homeTitle, SEARCH_LIMITS.homeTitle, {
      missing: 'Search and sharing needs a title.',
      label: 'The title',
    }),
    ...bounds('description', values.description, SEARCH_LIMITS.description, {
      missing: 'Search and sharing needs a description.',
      label: 'The description',
    }),
  ];
  const { picture } = values;
  if (!picture) {
    checks.push({
      code: 'NO_SHARING_PICTURE',
      level: 'warning',
      field: 'picture',
      words: 'No default sharing picture. Links to Home and the pages show no picture when shared.',
    });
    return checks;
  }
  if (!picture.alt) {
    checks.push({
      code: 'PICTURE_DESCRIPTION_REQUIRED',
      level: 'stop',
      field: 'alt',
      words: "Describe the picture for people who can't see it.",
    });
  } else if (length(picture.alt) > SEARCH_LIMITS.alt.max) {
    checks.push({
      code: 'FIELD_TOO_LONG',
      level: 'stop',
      field: 'alt',
      words: `Keep the description to ${SEARCH_LIMITS.alt.max} characters.`,
    });
  }
  if (!picture.credit || (picture.credit.source !== 'OWN' && !picture.credit.author)) {
    checks.push({
      code: 'PICTURE_CREDIT_REQUIRED',
      level: 'stop',
      field: 'credit',
      words: 'Say who took the picture.',
    });
  }
  return checks;
}

// ------------------------------------------------------------------ site_settings (C §5.5)

/** The `site_settings` columns a publish writes, by field. A unit test proves the map is total. */
export const SETTINGS_COLUMNS = {
  'contact-and-footer': {
    phone: 'contact_phone',
    email: 'contact_email',
    contactLine: 'contact_line',
    hoursNote: 'hours_note',
    footerLine: 'footer_line',
  },
  'search-and-sharing': {
    homeTitle: 'seo',
    description: 'seo',
    picture: 'sharing_upload_id',
  },
} as const;

/** What `app_content_publish` writes to `site_settings`, built field by field (never a spread). */
export function contactSettings(values: ContactValues) {
  return {
    contactPhone: usPhone(values.phone) ?? values.phone,
    contactEmail: values.email.toLowerCase(),
    contactLine: values.contactLine,
    hoursNote: values.hoursNote,
    footerLine: values.footerLine,
  };
}

export function searchSettings(values: SearchValues) {
  return {
    seoTitle: values.homeTitle,
    seoDescription: values.description,
    sharingUploadId: values.picture?.uploadId ?? null,
    sharingAlt: values.picture?.alt || null,
    sharingCredit: values.picture?.credit ?? null,
  };
}
