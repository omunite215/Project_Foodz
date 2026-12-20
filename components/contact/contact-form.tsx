'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { submitContactAction } from '@/server/modules/contact/public-actions';
import { checkContactFields, CONTACT_RULES } from '@/server/modules/contact/rules';
import type { ContactSent, ContactViewer } from '@/server/modules/contact/schema';
import { focusFirstInvalid, focusThenAnnounce } from '@/components/forms/feedback';
import { FieldShell } from '@/components/forms/field-shell';
import { FormAlert } from '@/components/forms/form-alert';
import { SubmitButton } from '@/components/forms/submit-button';
import { CHECK_FAILED_TEXT, Turnstile, type TurnstileHandle } from '@/components/forms/turnstile';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { type ActionFailure, callAction } from '@/lib/action-result';
import {
  CONTACT_TOPICS,
  type ContactTopic,
  isUrgentTopic,
  takesOrderNumber,
  TOPIC_LABELS,
} from '@/lib/contact-topics';
import { useOnline } from '@/lib/use-online';
import { cn } from '@/lib/utils';

/*
 * The contact form (F14 design 1): a topic, a name, an email for guests, an optional phone, an
 * order number for order questions, and the message. Checked here on submit with the server's
 * own rules, then Turnstile, then the action. One key per opening of the form, so a double press
 * or a retry after a dropped answer is one message.
 */

type Field = 'topic' | 'name' | 'email' | 'phone' | 'orderRef' | 'message';
const FIELD_ORDER: Field[] = ['topic', 'name', 'email', 'phone', 'orderRef', 'message'];

const TEXTAREA =
  'block field-sizing-content min-h-40 max-h-96 w-full rounded-xl border border-input bg-white px-5 py-3 text-body-4 text-neutral-2 outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20';

const newKey = () => crypto.randomUUID();

export function ContactForm({
  viewer,
  initialTopic,
  phoneDisplay,
}: {
  viewer: ContactViewer | null;
  initialTopic: ContactTopic | null;
  phoneDisplay: string | null;
}) {
  const id = useId();
  const online = useOnline();
  const formRef = useRef<HTMLFormElement>(null);
  const turnstileRef = useRef<TurnstileHandle>(null);
  const key = useRef<string | null>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [sent, setSent] = useState<ContactSent | null>(null);
  const [values, setValues] = useState({
    topic: initialTopic ?? '',
    name: viewer?.name ?? '',
    email: '',
    phone: viewer?.phone ?? '',
    orderRef: '',
    message: '',
  });
  const ids: Record<Field, string> = {
    topic: `${id}-topic`,
    name: `${id}-name`,
    email: `${id}-email`,
    phone: `${id}-phone`,
    orderRef: `${id}-order`,
    message: `${id}-message`,
  };
  const signedIn = viewer !== null;
  const topic = CONTACT_TOPICS.find((known) => known === values.topic) ?? null;
  const length = Array.from(values.message).length;
  const showCounter = length >= CONTACT_RULES.messageMax - 200;

  const set = (field: Field, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const check = () => {
    const result = checkContactFields(values, { signedIn });
    if (result.ok) return true;
    const next: Partial<Record<Field, string>> = {};
    for (const field of FIELD_ORDER) {
      const words = result.fieldErrors[field]?.[0];
      if (words) next[field] = words;
    }
    setErrors(next);
    focusFirstInvalid(formRef.current);
    return false;
  };

  async function submit() {
    if (busyRef.current) return;
    setFailure(null);
    if (!check()) return;
    if (!online) {
      setFailure({ code: 'OFFLINE', message: "You're offline. Your message is still here." });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    key.current ??= newKey();
    try {
      const captchaToken = await turnstileRef.current?.token();
      if (!captchaToken) {
        setFailure({ code: 'CAPTCHA_UNAVAILABLE', message: CHECK_FAILED_TEXT });
        focusThenAnnounce(null, CHECK_FAILED_TEXT);
        return;
      }
      const outcome = await callAction(() =>
        submitContactAction({
          key: key.current ?? newKey(),
          topic: values.topic,
          name: values.name,
          ...(signedIn ? {} : { email: values.email }),
          phone: values.phone,
          ...(takesOrderNumber(topic) ? { orderRef: values.orderRef } : {}),
          message: values.message,
          captchaToken,
          signedIn,
        }),
      );
      if (outcome.ok) {
        setSent(outcome.data);
        key.current = null;
        requestAnimationFrame(() => document.getElementById(`${id}-sent`)?.focus());
        return;
      }
      const error = outcome.error;
      const fields = error.fieldErrors ?? {};
      const fromServer: Partial<Record<Field, string>> = {};
      for (const field of FIELD_ORDER) {
        const words = fields[field]?.[0];
        if (words) fromServer[field] = words;
      }
      if (Object.keys(fromServer).length > 0) {
        setErrors(fromServer);
        focusFirstInvalid(formRef.current);
        return;
      }
      // A key already used by someone else: start a fresh one for the next press.
      if (error.code === 'CONFLICT') key.current = null;
      setFailure(error);
      focusThenAnnounce(`${id}-alert`, error.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      setChallenge(false);
    }
  }

  if (sent) {
    return (
      <div className="flex flex-col items-center text-center">
        <Image
          src="/illustrations/mail-sent.svg"
          alt=""
          width={220}
          height={160}
          className="h-auto w-44 md:w-56"
        />
        <h2
          id={`${id}-sent`}
          tabIndex={-1}
          className="mt-6 font-heading text-h5 text-neutral-1 focus-visible:outline-none md:text-h4"
        >
          Thanks, {sent.firstName}. We got your message.
        </h2>
        <p className="mt-3 max-w-md text-body-4 text-neutral-3">
          Your reference is{' '}
          <strong className="text-neutral-1 tabular-nums">{sent.reference}</strong>.{' '}
          {sent.demo
            ? 'This is the demo account, so no email reply comes back.'
            : isUrgentTopic(sent.topic)
              ? `We answer allergy questions first and will reply to ${sent.email} soon.`
              : `We'll reply to ${sent.email}, usually within one working day.`}
        </p>
        {isUrgentTopic(sent.topic) && phoneDisplay ? (
          <p className="mt-3 max-w-md text-body-4 text-neutral-3">
            Ordering now? Call us on {phoneDisplay} before you order.
          </p>
        ) : null}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild size="touch">
            <Link href="/menu">Back to the menu</Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="touch"
            className="bg-white"
            onClick={() => {
              setSent(null);
              setValues((current) => ({ ...current, orderRef: '', message: '' }));
            }}
          >
            Send another message
          </Button>
        </div>
      </div>
    );
  }

  const captchaFailed =
    failure?.code === 'CAPTCHA_UNAVAILABLE' || failure?.code === 'CAPTCHA_FAILED';

  return (
    <div>
      <noscript>
        <FormAlert variant="info" className="mb-6">
          Turn on JavaScript to send a message. We use it for a quick security check. You can still
          call or email us.
        </FormAlert>
      </noscript>
      {failure ? (
        <div id={`${id}-alert`} tabIndex={-1} className="mb-6 focus-visible:outline-none">
          <FormAlert
            variant="error"
            action={
              captchaFailed ? (
                <Button
                  type="button"
                  variant="outline"
                  size="touch"
                  className="bg-white"
                  onClick={() => void submit()}
                >
                  Try again
                </Button>
              ) : null
            }
          >
            {failure.message}
          </FormAlert>
        </div>
      ) : null}
      <form
        ref={formRef}
        noValidate
        method="post"
        aria-label="Send us a message"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="space-y-6">
          <FieldShell id={ids.topic} label="What is it about?" error={errors.topic}>
            {(control) => (
              <NativeSelect
                {...control}
                size="touch"
                className="w-full"
                name="topic"
                value={values.topic}
                onChange={(event) => set('topic', event.target.value)}
              >
                <NativeSelectOption value="" disabled>
                  Choose a topic
                </NativeSelectOption>
                {CONTACT_TOPICS.map((option) => (
                  <NativeSelectOption key={option} value={option}>
                    {TOPIC_LABELS[option]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FieldShell>
          {topic && isUrgentTopic(topic) ? (
            <FormAlert variant="warning">
              About to order? {phoneDisplay ? `Call us on ${phoneDisplay} first` : 'Call us first'},
              so the kitchen knows before it cooks. We answer allergy messages first.
            </FormAlert>
          ) : null}

          <div className="grid gap-6 md:grid-cols-2">
            <FieldShell id={ids.name} label="Name" error={errors.name}>
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  autoComplete="name"
                  autoCapitalize="words"
                  maxLength={CONTACT_RULES.nameMax + 20}
                  value={values.name}
                  onChange={(event) => set('name', event.target.value)}
                />
              )}
            </FieldShell>
            {signedIn ? (
              <div>
                <p className="text-body-4 font-medium text-neutral-1">Email</p>
                <p className="mt-2 flex min-h-11 items-center text-body-4 [overflow-wrap:anywhere] text-neutral-2">
                  {viewer.email}
                </p>
                <p className="mt-1 text-body-5 text-neutral-3">
                  We reply to your account&apos;s email.
                </p>
              </div>
            ) : (
              <FieldShell
                id={ids.email}
                label="Email"
                hint="We reply here. We never add it to a mailing list."
                error={errors.email}
              >
                {(control) => (
                  <Input
                    {...control}
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={CONTACT_RULES.emailMax}
                    value={values.email}
                    onChange={(event) => set('email', event.target.value)}
                  />
                )}
              </FieldShell>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <FieldShell
              id={ids.phone}
              label="Phone"
              optional
              hint="Only if a call is easier."
              error={errors.phone}
            >
              {(control) => (
                <Input
                  {...control}
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  maxLength={40}
                  value={values.phone}
                  onChange={(event) => set('phone', event.target.value)}
                />
              )}
            </FieldShell>
            {takesOrderNumber(topic) ? (
              <FieldShell
                id={ids.orderRef}
                label="Order number"
                optional
                hint="It's on your receipt, like 1042."
                error={errors.orderRef}
              >
                {(control) => (
                  <Input
                    {...control}
                    name="orderRef"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={20}
                    value={values.orderRef}
                    onChange={(event) => set('orderRef', event.target.value)}
                  />
                )}
              </FieldShell>
            ) : null}
          </div>

          <FieldShell
            id={ids.message}
            label="Message"
            hint={
              <span className="flex flex-wrap justify-between gap-x-4">
                <span>At least 20 characters.</span>
                {showCounter ? (
                  <span
                    className={cn(
                      'tabular-nums',
                      length > CONTACT_RULES.messageMax && 'font-medium text-destructive',
                    )}
                  >
                    {length.toLocaleString('en-US')}/
                    {CONTACT_RULES.messageMax.toLocaleString('en-US')}
                  </span>
                ) : null}
              </span>
            }
            error={errors.message}
          >
            {(control) => (
              <textarea
                {...control}
                name="message"
                rows={6}
                className={TEXTAREA}
                value={values.message}
                onChange={(event) => set('message', event.target.value)}
              />
            )}
          </FieldShell>
        </div>

        <SubmitButton
          pending={busy}
          pendingLabel={challenge ? 'Checking…' : 'Sending…'}
          className="mt-8 w-full md:w-auto md:min-w-48"
        >
          Send message
        </SubmitButton>
        <Turnstile ref={turnstileRef} action="contact" onChallenge={setChallenge} />
      </form>
    </div>
  );
}
