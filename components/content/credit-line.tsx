import type { CreditLine as CreditLineData } from '@/lib/photo-credit';

/*
 * A picture's credit (F12.5 §6.4, F13 S4.2), drawn from its structured parts: every piece is
 * text or a link this component builds; nothing is HTML. Links leave the site, so they carry
 * `rel="noopener noreferrer"`.
 */

const LINK =
  'underline underline-offset-2 hover:text-neutral-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid';

function Part({ text, href }: { text: string; href: string | null }) {
  if (!href) return <>{text}</>;
  return (
    <a href={href} rel="noopener noreferrer" className={LINK}>
      {text}
    </a>
  );
}

export function CreditLine({ line, className }: { line: CreditLineData; className?: string }) {
  if (line.form === 'site') {
    return (
      <p className={className}>
        Photo by <Part {...line.author} /> on{' '}
        {line.site ? <Part text={line.site.text} href={line.site.href} /> : null}
      </p>
    );
  }
  const tail = (
    <>
      {line.license ? (
        <>
          , <Part text={line.license.text} href={line.license.href} />
        </>
      ) : null}
      {line.made ? `, ${line.made}` : null}
    </>
  );
  if (line.form === 'cc' && line.title) {
    return (
      <p className={className}>
        “<Part {...line.title} />” by <Part {...line.author} />
        {tail}
      </p>
    );
  }
  return (
    <p className={className}>
      {line.title ? <Part {...line.title} /> : 'Photo'} by <Part {...line.author} />
      {tail}
    </p>
  );
}
