/*
 * The two-factor QR code (F11 design 5, D22, open item 4): drawn from the server's module grid
 * as one SVG path, dark modules on white with a 4-module quiet zone, even in a dark theme
 * (scanners need dark on light). No HTML is injected; the key is shown as text beside it.
 */

const QUIET = 4;

/** One path for every dark module, row by row, merging runs ("M x y h n v1 h-n z"). */
export function qrPath(grid: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  grid.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      let end = x;
      while (end < row.length && row[end]) end += 1;
      parts.push(`M${x + QUIET} ${y + QUIET}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  });
  return parts.join('');
}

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
