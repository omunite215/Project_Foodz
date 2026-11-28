/** The two-factor QR code's quiet zone, in modules (F11 design 5). */
export const QR_QUIET = 4;

/** One SVG path for every dark module, row by row, merging runs ("M x y h n v1 h-n z"). */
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
      parts.push(`M${x + QR_QUIET} ${y + QR_QUIET}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  });
  return parts.join('');
}
