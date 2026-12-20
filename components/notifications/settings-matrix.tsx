'use client';

import { Check, CircleAlert } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  setNotificationSettingAction,
  submitNotificationSettings,
} from '@/server/modules/notifications/actions';
import type {
  SettingCell,
  SettingRowView,
  SettingsView,
} from '@/server/modules/notifications/service';
import { FormAlert } from '@/components/forms/form-alert';
import { Button } from '@/components/ui/button';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { cn } from '@/lib/utils';

/*
 * What we tell you, in the app and by email (F17 design 3, 6, 7): a card per category, each
 * with its two channels. A cell that can't be turned off reads as words ("Always", "Not sent"),
 * never as a greyed switch. Switches are native checkboxes with `role="switch"` inside one plain
 * form: before scripts, "Save settings" posts the whole form; with scripts each switch saves on
 * change (the last tap wins) and says "Saved" beside itself.
 */

const subscribeToNothing = () => () => undefined;
const scriptedNow = () => true;
const scriptedOnServer = () => false;

const CHANNEL_WORDS = { app: 'In the app', email: 'By email' } as const;
const SAVED_MS = 3000;

type CellState = { on: boolean; status: 'idle' | 'saved' | 'failed'; message?: string };

function failureWords(code: string, message: string): string {
  if (code === 'OFFLINE') {
    return "You're offline, so we couldn't save that. Try again when you're back online.";
  }
  if (code === 'EMAIL_NOT_CONFIRMED' || code === 'DEMO_READ_ONLY' || code === 'RATE_LIMITED') {
    return message;
  }
  return "We couldn't save that just now. Please try again.";
}

function FormSwitch({
  name,
  label,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange?: (on: boolean) => void;
}) {
  return (
    <label className="relative inline-flex min-h-11 cursor-pointer items-center has-disabled:cursor-not-allowed">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        name={name}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange?.(event.currentTarget.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className="flex h-6 w-11 items-center rounded-full bg-input p-0.5 transition-colors peer-checked:bg-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-focus-visible:outline-solid peer-disabled:opacity-50 motion-reduce:transition-none [&>span]:transition-transform peer-checked:[&>span]:translate-x-5 motion-reduce:[&>span]:transition-none"
      >
        <span className="size-5 rounded-full bg-background shadow-sm" />
      </span>
    </label>
  );
}

function ChannelCell({
  row,
  cell,
  state,
  demo,
  onToggle,
}: {
  row: SettingRowView;
  cell: SettingCell;
  state: CellState | undefined;
  demo: boolean;
  onToggle: (on: boolean) => void;
}) {
  if (cell.kind === 'words') {
    return (
      <span
        className={cn(
          'text-body-5',
          cell.words === 'Not sent' ? 'text-muted-foreground' : 'text-strong',
        )}
      >
        {cell.words}
      </span>
    );
  }
  const on = state?.on ?? cell.on;
  if (demo) return <span className="text-body-5 text-strong">{on ? 'On' : 'Off'}</span>;
  return (
    <span className="flex items-center gap-3">
      {state?.status === 'saved' ? (
        <span className="flex items-center gap-1 text-body-5 text-brand-strong">
          <Check className="size-4" aria-hidden />
          Saved
        </span>
      ) : null}
      <FormSwitch
        name={`${row.category}.${cell.channel}`}
        label={`${row.label}, ${cell.channel === 'app' ? 'in the app' : 'by email'}`}
        checked={on}
        onChange={onToggle}
      />
    </span>
  );
}

export function SettingsMatrix({
  view,
  saved,
  error,
  tone,
}: {
  view: SettingsView;
  /** Answered after the plain form saved (`?saved=1`). */
  saved: boolean;
  /** The plain form's failure code (`?error=`). */
  error: string | null;
  tone?: 'partner';
}) {
  const [cells, setCells] = useState<Record<string, CellState>>({});
  // False in the server's HTML and before scripts; true once hydrated (switches save on change).
  const scripted = useSyncExternalStore(subscribeToNothing, scriptedNow, scriptedOnServer);
  const queue = useRef(new Map<string, { running: boolean; wanted: boolean }>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
    };
  }, []);

  const setCell = (key: string, next: CellState) =>
    setCells((current) => ({ ...current, [key]: next }));

  async function save(row: SettingRowView, channel: 'app' | 'email', key: string) {
    const slot = queue.current.get(key);
    if (!slot || slot.running) return;
    slot.running = true;
    let sent: boolean;
    let outcome;
    do {
      sent = slot.wanted;
      const on = sent;
      // oxlint-disable-next-line no-await-in-loop -- one switch, its changes in turn (last wins)
      outcome = await callAction(() =>
        setNotificationSettingAction({
          surface: view.surface,
          category: row.category,
          channel,
          on,
        }),
      );
    } while (slot.wanted !== sent);
    slot.running = false;
    const previous = timers.current.get(key);
    if (previous) clearTimeout(previous);
    if (outcome.ok) {
      setCell(key, { on: sent, status: 'saved' });
      announce('Saved');
      timers.current.set(
        key,
        setTimeout(() => setCell(key, { on: sent, status: 'idle' }), SAVED_MS),
      );
      return;
    }
    // The switch goes back to where it was before this change.
    const message = failureWords(outcome.error.code, outcome.error.message);
    slot.wanted = !sent;
    setCell(key, { on: !sent, status: 'failed', message });
    announce(message);
  }

  function toggle(row: SettingRowView, channel: 'app' | 'email', on: boolean) {
    const key = `${row.category}.${channel}`;
    setCell(key, { on, status: 'idle' });
    const slot = queue.current.get(key) ?? { running: false, wanted: on };
    slot.wanted = on;
    queue.current.set(key, slot);
    void save(row, channel, key);
  }

  const offersRow = view.rows.find((row) => row.email.needsConfirmedEmail);

  return (
    <form action={submitNotificationSettings} aria-label="Notification settings">
      <input type="hidden" name="surface" value={view.surface} />
      {view.demo ? (
        <FormAlert variant="info" tone={tone} className="mb-6">
          Demo accounts can&apos;t change notification settings. Create your own account to choose
          yours.
        </FormAlert>
      ) : null}
      {offersRow && !view.emailConfirmed && !view.demo ? (
        <FormAlert variant="warning" tone={tone} className="mb-6">
          We can&apos;t email you yet. Confirm your email to get these.
        </FormAlert>
      ) : null}
      {saved && !scripted ? (
        <FormAlert variant="success" tone={tone} className="mb-6">
          Saved
        </FormAlert>
      ) : null}
      {error ? (
        <FormAlert variant="error" tone={tone} className="mb-6" role="alert">
          {failureWords(error, "We couldn't save that just now. Please try again.")}
        </FormAlert>
      ) : null}
      <ul className="space-y-3">
        {view.rows.map((row) => (
          <li
            key={row.category}
            className="rounded-2xl border border-border bg-card p-5 text-card-foreground"
          >
            <h2 className="text-body-3 font-semibold text-strong">{row.label}</h2>
            <p className="mt-1 text-body-5 text-muted-foreground">{row.hint}</p>
            <dl className="mt-3 divide-y divide-border border-t border-border">
              {(['app', 'email'] as const).map((channel) => {
                const key = `${row.category}.${channel}`;
                const state = cells[key];
                return (
                  <div
                    key={channel}
                    className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-1.5"
                  >
                    <dt className="text-body-5 font-medium text-strong">
                      {CHANNEL_WORDS[channel]}
                    </dt>
                    <dd>
                      <ChannelCell
                        row={row}
                        cell={row[channel]}
                        state={state}
                        demo={view.demo}
                        onToggle={(on) => toggle(row, channel, on)}
                      />
                    </dd>
                    {state?.status === 'failed' ? (
                      <dd
                        role="alert"
                        className="col-span-2 flex items-start gap-2 pb-1 text-body-5 text-destructive"
                      >
                        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                        {state.message}
                      </dd>
                    ) : null}
                  </div>
                );
              })}
            </dl>
          </li>
        ))}
      </ul>
      {view.demo || scripted ? null : (
        <Button type="submit" size="touch" className="mt-6 w-full md:w-auto">
          Save settings
        </Button>
      )}
    </form>
  );
}
