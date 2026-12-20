import type { ComponentProps } from 'react';
import { Input as BaseInput } from '@/components/ui/input';
import { Textarea as BaseTextarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/*
 * The promotions forms' text fields (F12 design 0, 2.4, 2.14). Title's `Input` is the Figma Text
 * Field; the Subtitle or description `Textarea` beside it takes the same look (16 px text, a
 * 20 px inset so the values line up, 12 px corners, white), keeping its own height rules. A
 * read-only value reads at `neutral-1` on `neutral-7` (design 0, "Locked fields"), where the
 * shared fields, as F5 set them, use `neutral-3`, and its border stays still under the pointer
 * (it can't be edited). A `readOnly` field inside a disabled fieldset (the schedule's, in the
 * demo) is a locked value too, so it keeps that look over the disabled grey. The shared fields
 * themselves are unchanged.
 */

const READ_ONLY_VALUE =
  'read-only:text-neutral-1 read-only:hover:border-neutral-6 [&[readonly]:disabled]:text-neutral-1';

export function Input({ className, ...props }: ComponentProps<typeof BaseInput>) {
  return <BaseInput className={cn(READ_ONLY_VALUE, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<typeof BaseTextarea>) {
  return (
    <BaseTextarea
      className={cn(
        'rounded-xl bg-white px-5 py-3 text-body-4 text-neutral-2 hover:border-neutral-3 md:text-body-4',
        READ_ONLY_VALUE,
        className,
      )}
      {...props}
    />
  );
}
