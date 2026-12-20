'use client';

import { ArrowLeft, Lock } from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, useState } from 'react';
import { deleteTagAction, saveTagAction, tagsListAction } from '@/server/modules/blog/tag-actions';
import { BLOG_LIMITS, type TagRow, type TagsPage } from '@/server/modules/blog/schema';
import { AdminPage } from '@/components/admin/admin-page';
import { ActionDialog } from '@/components/board/dialogs/action-dialog';
import { TagBadge } from '@/components/blog/tag-badge';
import { FormAlert } from '@/components/forms/form-alert';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { callAction } from '@/lib/action-result';
import { announce } from '@/lib/announce';
import { cn } from '@/lib/utils';
import { CARD, Counter, describedBy, HINT, LABEL } from './fields';

/*
 * The blog's tags (F13 design 7, A150): up to 30, each with a name and one of eight colours.
 * A rename of a tag on posts asks first, since readers see the new name at once; a tag that is
 * the last one on a post can't go. The demo admin reads the list.
 */

const COLORS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
// The strong tag colours as swatches, written out so the stylesheet keeps them.
const SWATCHES: Record<number, string> = {
  1: 'bg-tag-1',
  2: 'bg-tag-2',
  3: 'bg-tag-3',
  4: 'bg-tag-4',
  5: 'bg-tag-5',
  6: 'bg-tag-6',
  7: 'bg-tag-7',
  8: 'bg-tag-8',
};
const READ_ONLY_WORDS = 'Read-only in the demo';
const BLOG_PATH: Route = '/admin/blog';

const usageWords = (row: TagRow) => {
  const total = row.publicPosts + row.otherPosts;
  if (total === 0) return 'On no posts';
  return `${row.publicPosts} published · ${row.otherPosts} not published`;
};

function ColorPicker({
  value,
  onChange,
  label,
  disabled,
}: {
  value: number;
  onChange: (color: number) => void;
  label: string;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled}>
      <legend className={LABEL}>{label}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {COLORS.map((color) => (
          <label
            key={color}
            className={cn(
              'flex size-11 cursor-pointer items-center justify-center rounded-full border-2',
              value === color ? 'border-neutral-1' : 'border-transparent',
            )}
          >
            <input
              type="radio"
              name={name}
              value={color}
              checked={value === color}
              onChange={() => onChange(color)}
              className="sr-only"
            />
            <span className={cn('size-7 rounded-full', SWATCHES[color])} aria-hidden />
            <span className="sr-only">Colour {color}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function TagsScreen({ initial }: { initial: TagsPage }) {
  const id = useId();
  const [page, setPage] = useState(initial);
  const [name, setName] = useState('');
  const [color, setColor] = useState(1);
  const [createProblem, setCreateProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string; color: number } | null>(null);
  const [editProblem, setEditProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [removing, setRemoving] = useState<TagRow | null>(null);
  const [removeProblem, setRemoveProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = async () => {
    const outcome = await callAction(() => tagsListAction());
    if (outcome.ok) setPage(outcome.data);
  };
  const done = async (words: string) => {
    setNotice(words);
    announce(words);
    await reload();
  };

  const create = async () => {
    setPending(true);
    setCreateProblem(null);
    const outcome = await callAction(() => saveTagAction({ name, color }));
    setPending(false);
    if (!outcome.ok) {
      setCreateProblem(outcome.error.fieldErrors?.name?.[0] ?? outcome.error.message);
      return;
    }
    setName('');
    await done(outcome.data.notice);
  };

  const saveEdit = async (confirmRename: boolean) => {
    if (!editing) return;
    setPending(true);
    setEditProblem(null);
    const outcome = await callAction(() =>
      saveTagAction({
        tagId: editing.id,
        name: editing.name,
        color: editing.color,
        ...(confirmRename ? { confirmRename: true } : {}),
      }),
    );
    setPending(false);
    if (!outcome.ok) {
      if (outcome.error.code === 'RENAME_CONFIRM_NEEDED') {
        setConfirm(outcome.error.message);
        return;
      }
      setConfirm(null);
      setEditProblem(outcome.error.fieldErrors?.name?.[0] ?? outcome.error.message);
      return;
    }
    setConfirm(null);
    setEditing(null);
    await done(outcome.data.notice);
  };

  const remove = async () => {
    if (!removing) return;
    setPending(true);
    setRemoveProblem(null);
    const outcome = await callAction(() => deleteTagAction({ tagId: removing.id }));
    setPending(false);
    if (!outcome.ok) {
      setRemoveProblem(outcome.error.message);
      return;
    }
    setRemoving(null);
    await done(outcome.data.notice);
  };

  const full = page.rows.length >= page.limit;

  return (
    <AdminPage title="Blog" titleAs="p">
      <div className="mx-auto w-full max-w-3xl px-4 pb-16 lg:px-6">
        <div className="pt-6">
          <Button asChild variant="ghost" size="touch" className="-ml-3 text-neutral-1">
            <Link href={BLOG_PATH}>
              <ArrowLeft className="size-5" aria-hidden />
              Back to the blog
            </Link>
          </Button>
        </div>
        <header className="mt-2">
          <h1 className="font-heading text-title-2 text-neutral-1">Tags</h1>
          <p className={HINT}>
            {page.rows.length} of {page.limit} tags. Readers browse the blog by them.
          </p>
        </header>

        <div className="mt-6 space-y-6">
          {page.canEdit ? null : (
            <FormAlert variant="info" icon={Lock}>
              {READ_ONLY_WORDS}. You can look at the tags; changes aren&apos;t saved.
            </FormAlert>
          )}
          {notice ? <FormAlert variant="success">{notice}</FormAlert> : null}

          {page.canEdit ? (
            <section aria-labelledby={`${id}-new`} className={cn(CARD, 'space-y-5')}>
              <h2 id={`${id}-new`} className="text-body-3 font-semibold text-neutral-1">
                New tag
              </h2>
              {full ? (
                <p className={HINT}>The blog has {page.limit} tags. Delete one to add another.</p>
              ) : (
                <form
                  noValidate
                  className="space-y-5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void create();
                  }}
                >
                  <div>
                    <div className="flex items-baseline justify-between gap-3">
                      <label htmlFor={`${id}-name`} className={LABEL}>
                        Name
                      </label>
                      <Counter value={name} cap={BLOG_LIMITS.tagName} />
                    </div>
                    <Input
                      id={`${id}-name`}
                      value={name}
                      onChange={(event) => {
                        setName(event.target.value);
                        setCreateProblem(null);
                      }}
                      aria-invalid={createProblem ? true : undefined}
                      aria-describedby={describedBy(createProblem && `${id}-name-error`)}
                      className="mt-2 h-12"
                    />
                    <FieldError id={`${id}-name-error`}>{createProblem}</FieldError>
                  </div>
                  <ColorPicker label="Colour" value={color} onChange={setColor} />
                  <div className="flex flex-wrap items-center gap-3">
                    <Button type="submit" size="touch" disabled={pending || name.trim() === ''}>
                      Add tag
                    </Button>
                    {name.trim() ? (
                      <span className="text-body-5 text-neutral-3">
                        Shows as <TagBadge name={name.trim()} color={color} />
                      </span>
                    ) : null}
                  </div>
                </form>
              )}
            </section>
          ) : null}

          <section aria-labelledby={`${id}-list`} className="space-y-3">
            <h2 id={`${id}-list`} className="sr-only">
              All tags
            </h2>
            {page.rows.length === 0 ? (
              <div className={CARD}>
                <EmptyState
                  illustration="noData"
                  title="No tags yet"
                  description="Add the first one above; posts need one to be published."
                />
              </div>
            ) : (
              <ul className="divide-y divide-neutral-6 overflow-hidden rounded-2xl border border-neutral-6 bg-white">
                {page.rows.map((row) => (
                  <li key={row.id} className="p-4 md:px-5">
                    {editing?.id === row.id ? (
                      <form
                        noValidate
                        className="space-y-4"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveEdit(false);
                        }}
                      >
                        <div>
                          <div className="flex items-baseline justify-between gap-3">
                            <label htmlFor={`${id}-edit-name`} className={LABEL}>
                              Name
                            </label>
                            <Counter value={editing.name} cap={BLOG_LIMITS.tagName} />
                          </div>
                          <Input
                            id={`${id}-edit-name`}
                            value={editing.name}
                            onChange={(event) => {
                              setEditing({ ...editing, name: event.target.value });
                              setEditProblem(null);
                            }}
                            aria-invalid={editProblem ? true : undefined}
                            aria-describedby={describedBy(
                              `${id}-edit-hint`,
                              editProblem && `${id}-edit-error`,
                            )}
                            className="mt-2 h-12"
                          />
                          <p id={`${id}-edit-hint`} className={HINT}>
                            Its address, /blog/tag/{row.slug}, stays the same.
                          </p>
                          <FieldError id={`${id}-edit-error`}>{editProblem}</FieldError>
                        </div>
                        <ColorPicker
                          label="Colour"
                          value={editing.color}
                          onChange={(next) => setEditing({ ...editing, color: next })}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button type="submit" size="touch" disabled={pending}>
                            Save
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="touch"
                            onClick={() => {
                              setEditing(null);
                              setEditProblem(null);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <TagBadge name={row.name} color={row.color} />
                          <p className="text-body-5 text-neutral-3">
                            /blog/tag/{row.slug} · {usageWords(row)}
                          </p>
                        </div>
                        {page.canEdit ? (
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="touch"
                              aria-label={`Edit ${row.name}`}
                              onClick={() => {
                                setEditing({ id: row.id, name: row.name, color: row.color });
                                setEditProblem(null);
                              }}
                            >
                              Edit
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="touch"
                              className="text-destructive"
                              aria-label={`Delete ${row.name}`}
                              onClick={() => {
                                setRemoving(row);
                                setRemoveProblem(null);
                              }}
                            >
                              Delete
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      <ActionDialog
        open={confirm !== null}
        title="Rename the tag?"
        description="Readers see the new name at once."
        pending={pending}
        safeLabel="Keep the old name"
        actionLabel="Rename"
        pendingLabel="Renaming…"
        footerNote="Readers see the new name at the next page load."
        onClose={() => setConfirm(null)}
        onSubmit={() => void saveEdit(true)}
      >
        <p className="text-body-4 text-neutral-2">{confirm}</p>
      </ActionDialog>

      <ActionDialog
        open={removing !== null}
        title={`Delete ${removing?.name ?? 'the tag'}?`}
        description="The tag comes off every post that has it."
        pending={pending}
        safeLabel="Keep it"
        actionLabel="Delete"
        pendingLabel="Deleting…"
        danger
        irreversible
        onClose={() => setRemoving(null)}
        onSubmit={() => void remove()}
      >
        <p className="text-body-4 text-neutral-2">
          {removing
            ? `${usageWords(removing)}. Its page, /blog/tag/${removing.slug}, goes too.`
            : ''}
        </p>
        <FieldError>{removeProblem}</FieldError>
      </ActionDialog>
    </AdminPage>
  );
}
