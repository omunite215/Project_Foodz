/*
 * F18 §4.6: a device's name from its user agent, from a small table of patterns (no package).
 * The stored text is shown only as text, beside this name.
 */

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'Mac'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

const BROWSERS: readonly (readonly [RegExp, string, boolean])[] = [
  // [pattern with the major version as group 1, name, show the version]
  [/SamsungBrowser\/(\d+)/, 'Samsung Internet', false],
  [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge', true],
  [/OPR\/(\d+)/, 'Opera', true],
  [/Firefox\/(\d+)/, 'Firefox', true],
  [/FxiOS\/(\d+)/, 'Firefox', true],
  [/CriOS\/(\d+)/, 'Chrome', true],
  [/Chrome\/(\d+)/, 'Chrome', true],
  [/Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//, 'Safari', false],
];

export const UNNAMED_DEVICE = 'A browser we couldn\u2019t name';

/** "Firefox 133 on Linux", "Safari on iPhone", "Samsung Internet on Android". */
export function deviceName(userAgent: string | null | undefined): string {
  if (!userAgent) return UNNAMED_DEVICE;
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  for (const [pattern, name, showVersion] of BROWSERS) {
    const match = pattern.exec(userAgent);
    if (!match) continue;
    // Phones keep the browser's name only: the version adds nothing there.
    const phone = system === 'iPhone' || system === 'iPad' || system === 'Android';
    const browser = showVersion && !phone ? `${name} ${match[1]}` : name;
    return system ? `${browser} on ${system}` : browser;
  }
  return UNNAMED_DEVICE;
}
