'use client';

import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import {
  Bold,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  type LucideIcon,
  Quote,
} from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { editorToStored } from '@/lib/content/document';
import { CONTENT_LINK_WORDS, type ContentLinkOptions, parseContentLink } from '@/lib/site-links';
import { cn } from '@/lib/utils';

/*
 * The post's body (F13 design 4, U5): TipTap with the parts the blog stores and nothing else:
 * bold, italic, links, headings 2 and 3, lists two deep and quotes. What it hands back is the
 * stored document (`editorToStored`); the page readers see is built from it on the server.
 */

/** The editor's own look matches the post page's (components/content/rich-text.tsx). */
const BODY = cn(
  'min-h-80 rounded-b-xl border border-t-0 border-neutral-5 bg-white px-4 py-3 text-body-3 text-neutral-2 outline-none',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid',
  '[&_p]:my-3 [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:font-heading [&_h2]:text-title-2 [&_h2]:text-neutral-1',
  '[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-body-2 [&_h3]:font-semibold [&_h3]:text-neutral-1',
  '[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1',
  '[&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-brand-strong [&_blockquote]:pl-4 [&_blockquote]:italic',
  '[&_a]:font-medium [&_a]:text-brand-strong [&_a]:underline [&_a]:underline-offset-4',
  '[&_strong]:font-semibold [&_strong]:text-neutral-1',
);

const EXTENSIONS = [
  StarterKit.configure({
    code: false,
    codeBlock: false,
    strike: false,
    underline: false,
    horizontalRule: false,
    heading: { levels: [2, 3] },
    link: { openOnClick: false, autolink: false, linkOnPaste: false },
  }),
];

function ToolButton({
  label,
  icon: Icon,
  active,
  disabled,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      className={cn(
        'inline-flex size-11 items-center justify-center rounded-lg text-neutral-2 hover:bg-neutral-7 disabled:opacity-50',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid',
        active && 'bg-brand-soft text-neutral-1',
      )}
    >
      <Icon className="size-5" aria-hidden />
    </button>
  );
}

export function BodyEditor({
  initial,
  editable,
  labelledBy,
  describedBy,
  invalid,
  onChange,
  linkOptions,
}: {
  initial: unknown;
  editable: boolean;
  labelledBy: string;
  describedBy?: string;
  invalid: boolean;
  onChange: (document: unknown) => void;
  /** Site pages (F15) also link the partner pages and sections (`#id`). */
  linkOptions?: ContentLinkOptions;
}) {
  const linkInputId = useId();
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const editor = useEditor({
    extensions: EXTENSIONS,
    content: initial && typeof initial === 'object' ? initial : undefined,
    editable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': labelledBy,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(invalid ? { 'aria-invalid': 'true' } : {}),
        ...(editable ? {} : { 'aria-readonly': 'true' }),
        class: BODY,
      },
    },
    onUpdate: ({ editor: current }) => onChange(editorToStored(current.getJSON())),
  });
  const marks = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current
        ? {
            bold: current.isActive('bold'),
            italic: current.isActive('italic'),
            link: current.isActive('link'),
            h2: current.isActive('heading', { level: 2 }),
            h3: current.isActive('heading', { level: 3 }),
            bullets: current.isActive('bulletList'),
            numbers: current.isActive('orderedList'),
            quote: current.isActive('blockquote'),
            href: String(current.getAttributes('link').href ?? ''),
          }
        : null,
  });

  const off = !editor || !editable;
  const run = (step: (chain: NonNullable<typeof editor>) => void) => {
    if (editor && editable) step(editor);
  };

  const openLink = () => {
    setLinkText(marks?.href ?? '');
    setLinkProblem(null);
    setLinkOpen(true);
  };
  const applyLink = () => {
    if (!editor) return;
    if (linkText.trim() === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkOpen(false);
      return;
    }
    const parsed = parseContentLink(linkText, linkOptions);
    if (!parsed.ok) {
      setLinkProblem(CONTENT_LINK_WORDS[parsed.problem](linkText.trim()));
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: parsed.href }).run();
    setLinkOpen(false);
  };

  return (
    <div>
      {editable ? (
        <div
          role="toolbar"
          aria-label="Formatting"
          aria-controls={labelledBy}
          className="flex flex-wrap gap-1 rounded-t-xl border border-neutral-5 bg-neutral-7 p-1"
        >
          <ToolButton
            label="Bold"
            icon={Bold}
            active={marks?.bold ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleBold().run())}
          />
          <ToolButton
            label="Italic"
            icon={Italic}
            active={marks?.italic ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleItalic().run())}
          />
          <ToolButton
            label={marks?.link ? 'Edit link' : 'Add link'}
            icon={Link2}
            active={marks?.link ?? false}
            disabled={off}
            onPress={openLink}
          />
          <span className="mx-1 w-px self-stretch bg-neutral-5" aria-hidden />
          <ToolButton
            label="Heading"
            icon={Heading2}
            active={marks?.h2 ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleHeading({ level: 2 }).run())}
          />
          <ToolButton
            label="Subheading"
            icon={Heading3}
            active={marks?.h3 ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleHeading({ level: 3 }).run())}
          />
          <ToolButton
            label="Bulleted list"
            icon={List}
            active={marks?.bullets ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleBulletList().run())}
          />
          <ToolButton
            label="Numbered list"
            icon={ListOrdered}
            active={marks?.numbers ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleOrderedList().run())}
          />
          <ToolButton
            label="Quote"
            icon={Quote}
            active={marks?.quote ?? false}
            disabled={off}
            onPress={() => run((e) => e.chain().focus().toggleBlockquote().run())}
          />
        </div>
      ) : null}
      {editor ? (
        <EditorContent
          editor={editor}
          className={editable ? undefined : '[&>div]:rounded-xl [&>div]:border-t'}
        />
      ) : (
        <div className={cn(BODY, 'animate-pulse bg-neutral-7')} aria-hidden />
      )}
      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              applyLink();
            }}
            className="space-y-5"
          >
            <DialogHeader>
              <DialogTitle>{marks?.link ? 'Edit link' : 'Add link'}</DialogTitle>
              <DialogDescription>
                A page on this site, like /menu or /blog/thai-curries, or a website starting with
                https://. Leave it empty to remove the link.
              </DialogDescription>
            </DialogHeader>
            <div>
              <label htmlFor={linkInputId} className="block text-body-4 font-medium text-neutral-1">
                Link
              </label>
              <Input
                id={linkInputId}
                value={linkText}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={linkProblem ? true : undefined}
                aria-describedby={linkProblem ? `${linkInputId}-problem` : undefined}
                onChange={(event) => {
                  setLinkText(event.target.value);
                  setLinkProblem(null);
                }}
                className="mt-1.5 h-12"
              />
              {linkProblem ? (
                <p
                  id={`${linkInputId}-problem`}
                  className="mt-1 text-body-5 font-medium text-destructive"
                >
                  {linkProblem}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="touch"
                onClick={() => setLinkOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="touch">
                {linkText.trim() === '' && marks?.link ? 'Remove link' : 'Save link'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
