/*
 * The CSV writer for the payouts report and a partner's entries (A64, B11): UTF-8 with a byte
 * order mark so spreadsheets read accents, commas, CRLF, a header row, money from cents with
 * integer maths, and a guard so a text cell can't run as a formula when the file is opened.
 */

import type { VehicleType } from '@/server/db/enums';
import { VEHICLE_WORDS } from '@/server/modules/partners/text';
import type { ReportFigures } from './schema';

const BOM = '﻿';

/** A cell the writer leaves exactly as given (amounts and counts); never prefixed. */
export interface CsvNumber {
  readonly kind: 'number';
  readonly value: string;
}

export type CsvCell = string | CsvNumber | null;

/** 12602 → "126.02", -14270 → "-142.70", built from cents with integer maths (E4.1). */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError('cents must be a safe integer');
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const dollars = Math.trunc(absolute / 100);
  const rest = absolute % 100;
  return `${sign}${dollars}.${String(rest).padStart(2, '0')}`;
}

export const money = (cents: number): CsvNumber => ({
  kind: 'number',
  value: centsToDecimal(cents),
});
export const count = (value: number): CsvNumber => ({
  kind: 'number',
  value: String(Math.trunc(value)),
});

const RISKY_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

/** A64.2: a text cell starting with = + - @ tab or CR gets a leading apostrophe. */
export function textCell(value: string): string {
  const guarded = RISKY_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

function cell(value: CsvCell): string {
  if (value === null) return '';
  if (typeof value === 'string') return textCell(value);
  return value.value;
}

export function csvLine(cells: readonly CsvCell[]): string {
  return cells.map(cell).join(',');
}

/** The whole file: BOM, header, rows, CRLF after every line. */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  return `${BOM}${[csvLine(header), ...rows.map(csvLine)].join('\r\n')}\r\n`;
}

/** F11 P76.3: the account's status, the last column of both exports. */
export type AccountStatus = 'active' | 'banned' | 'deleted';

export const accountStatusOf = (row: { deleted: boolean; banned: boolean }): AccountStatus =>
  row.deleted ? 'deleted' : row.banned ? 'banned' : 'active';

/**
 * One report row (A64.1): the partner, the vehicle in the screens' words ("Bicycle or e-bike",
 * never the enum, review P6), the range and the figures.
 */
export function reportCsvRow(
  row: { partnerId: string; name: string; vehicle: VehicleType; status: AccountStatus },
  range: { from: string; to: string },
  figures: ReportFigures,
): CsvCell[] {
  return [
    row.partnerId,
    row.name,
    VEHICLE_WORDS[row.vehicle] ?? row.vehicle,
    range.from,
    range.to,
    count(figures.deliveries),
    money(figures.deliveryPayCents),
    money(figures.tipsCents),
    money(figures.adjustmentsCents),
    money(figures.earnedCents),
    money(figures.cashCollectedCents),
    money(figures.cashHandedInCents),
    money(figures.paidOutCents),
    money(figures.openingCents),
    money(figures.closingCents),
    row.status,
  ];
}
