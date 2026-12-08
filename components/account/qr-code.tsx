/*
 * The two-factor QR code (F11 design 5, D22, open item 4): drawn from the server's module grid
 * as one SVG path, dark modules on white with a 4-module quiet zone, even in a dark theme
 * (scanners need dark on light). No HTML is injected; the key is shown as text beside it.
 */

import { QR_QUIET as QUIET, qrPath } from '@/lib/qr-path';

export function QrCode({ grid, label }: { grid: readonly (readonly boolean[])[]; label: string }) {
  const size = (grid.length || 21) + QUIET * 2;
  return (
    <figure className="w-fit rounded-xl border border-neutral-6 bg-white p-4">
      <svg
        // An SVG drawn from the grid: role="img" with its name is how it's read.
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
        role="img"
        aria-label={label}
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
        className="size-[184px] md:size-[200px]"
      >
        <rect width={size} height={size} className="fill-white" />
        <path d={qrPath(grid)} className="fill-neutral-1" />
      </svg>
    </figure>
  );
}
