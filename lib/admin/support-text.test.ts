import { describe, expect, it } from 'vitest';
import {
  activeChips,
  caseTimesRows,
  dueParts,
  urgentBannerRows,
  reportActionWords,
  reportDecisionWords,
  caseCountWords,
  caseTitle,
  clearFilters,
  filterCount,
  holderWords,
  queueCaption,
  queueHref,
  queueQueryFromSearch,
  sentWords,
  shortPerson,
  showingWords,
  sidebarSupportName,
} from './support-text';

const TZ = 'America/New_York';
const clock = () => '8:24 pm';

describe('the queue address (design 3.3)', () => {
  it('reads the address leniently and writes back only what differs', () => {
    const query = queueQueryFromSearch(
      new URLSearchParams(
        'tab=mine&kind=refund&who=unassigned&paid=cash&flag=customer&q=+S3001+&page=2&from=2026-11-01',
      ),
    );
    expect(query).toMatchObject({
      tab: 'mine',
      kind: 'refund',
      who: 'unassigned',
      paid: 'cash',
      flaggedCustomer: true,
      flaggedCourier: false,
      q: 'S3001',
      page: 2,
      from: '2026-11-01',
    });
    expect(queueHref(query)).toBe(
      '/admin/support?tab=mine&kind=refund&who=unassigned&paid=cash&flag=customer&from=2026-11-01&q=S3001&page=2',
    );
    const fallback = queueQueryFromSearch({
      tab: 'nope',
      kind: 'x',
      page: '-3',
      from: 'yesterday',
    });
    expect(fallback).toMatchObject({ tab: 'open', kind: undefined, page: 1, from: undefined });
    expect(queueHref(fallback)).toBe('/admin/support');
  });

  it('counts filters and gives each its removable chip', () => {
    const query = queueQueryFromSearch(new URLSearchParams('paid=cash&flag=both&reason=cold'));
    expect(filterCount(query)).toBe(4);
    const chips = activeChips(query);
    expect(chips.map((chip) => chip.label)).toEqual([
      'Cold',
      'Cash',
      'Flagged customers',
      'Flagged couriers',
    ]);
    expect(chips[1]?.without.paid).toBeUndefined();
    expect(filterCount(clearFilters(query))).toBe(0);
  });
});

describe('queue words', () => {
  it('counts and captions', () => {
    expect(caseCountWords(0)).toBe('No cases');
    expect(caseCountWords(1)).toBe('1 case');
    expect(caseCountWords(3)).toBe('3 cases');
    expect(showingWords(1, 50, 6)).toBe('Showing 1–6 of 6');
    expect(showingWords(2, 50, 75)).toBe('Showing 51–75 of 75');
    expect(queueCaption('open', 6)).toBe('Open cases, most urgent first, 6 cases');
  });

  it('names the sidebar link with its count', () => {
    expect(sidebarSupportName(0, 0)).toBe('Support');
    expect(sidebarSupportName(6, 1)).toBe('Support, 6 cases need action, 1 overdue');
    expect(sidebarSupportName(1, 0)).toBe('Support, 1 case needs action');
  });

  it('says when a case was sent, in store time', () => {
    const now = new Date('2026-11-21T01:20:00Z');
    expect(sentWords('2026-11-21T00:55:00Z', now, TZ)).toBe('7:55 pm');
    expect(sentWords('2026-11-20T02:10:00Z', now, TZ)).toBe('Yesterday, 9:10 pm');
    expect(sentWords('2026-11-18T15:00:00Z', now, TZ)).toBe('Wed, Nov 18');
  });
});

describe('case words (design 3.7)', () => {
  it('shortens people and titles each kind', () => {
    expect(shortPerson('Hana Kim')).toBe('Hana K.');
    expect(shortPerson(null)).toBe('Deleted customer');
    const facts = {
      customer: 'Hana Kim',
      courier: 'Diego Alvarez',
      orderNumber: 'S3001',
      incident: null,
      cancel: false,
    };
    expect(caseTitle('REFUND', facts)).toBe("Hana K.'s request about order S3001");
    expect(caseTitle('ABOUT_COURIER', facts)).toBe("Hana K.'s report about Diego Alvarez");
    expect(
      caseTitle('FROM_COURIER', {
        ...facts,
        courier: 'Luis Moreno',
        incident: 'Waited too long for the food',
      }),
    ).toBe("Luis Moreno's report: waited too long for the food");
    expect(caseTitle('ORDER_HELP', { ...facts, cancel: true })).toBe(
      'Hana K. asked to cancel order S3001',
    );
  });

  it('words the holder line', () => {
    expect(holderWords(null, clock)).toBe('Unassigned');
    expect(holderWords({ name: 'Morgan Diaz', since: 'x', idle: false, mine: true }, clock)).toBe(
      'You have this · since 8:24 pm',
    );
    expect(holderWords({ name: 'Noor Rahman', since: 'x', idle: true, mine: false }, clock)).toBe(
      'Noor Rahman has this · since 8:24 pm · idle 1 h',
    );
  });
});

describe('due timer words (F10 S8)', () => {
  it('splits before the figure so it stays with its unit', () => {
    expect(dueParts('Due soon · 4 min')).toEqual({ lead: 'Due soon · ', figure: '4 min' });
    expect(dueParts('Overdue 12 min')).toEqual({ lead: 'Overdue ', figure: '12 min' });
    expect(dueParts('Due in 1 h 39 min')).toEqual({ lead: 'Due in ', figure: '1 h 39 min' });
    expect(dueParts('Due now')).toEqual({ lead: 'Due now', figure: '' });
    expect(dueParts('Paused · opens 11:00 am')).toEqual({
      lead: 'Paused · opens ',
      figure: '11:00 am',
    });
  });
});

describe("the Reports tab's words (F10 S5)", () => {
  it('capitalises the stored decision and action', () => {
    expect(reportDecisionWords('upheld')).toBe('Upheld');
    expect(reportDecisionWords('dismissed')).toBe('Dismissed');
    expect(reportDecisionWords(null)).toBe('Open');
    expect(reportActionWords('warned')).toBe('Warned');
    expect(reportActionWords('suspended')).toBe('Suspended');
    expect(reportActionWords('none')).toBe('No further action');
    expect(reportActionWords(null)).toBe('—');
  });
});

const nyClock = (iso: string) =>
  new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/New_York',
  })
    .format(new Date(iso))
    .replace(' PM', ' pm')
    .replace(' AM', ' am');

describe("the case's times (A72.1, design 3.11)", () => {
  const promised = { from: '2026-11-21T00:35:00Z', to: '2026-11-21T00:50:00Z' };

  it('says the window, when and how it was handed over, and how late', () => {
    expect(
      caseTimesRows(
        { promised, deliveredAt: '2026-11-21T00:46:00Z', handover: 'code' },
        null,
        nyClock,
      ),
    ).toEqual([
      { label: 'Promised', value: '7:35 pm–7:50 pm' },
      { label: 'Delivered', value: '7:46 pm · with the code' },
    ]);
    expect(
      caseTimesRows(
        { promised, deliveredAt: '2026-11-21T01:28:00Z', handover: 'staff-confirmed' },
        { reason: null, staff: { name: 'Morgan Diaz', role: 'support' } },
        nyClock,
      ),
    ).toEqual([
      { label: 'Promised', value: '7:35 pm–7:50 pm' },
      { label: 'Delivered', value: '8:28 pm · confirmed by Morgan Diaz (Support)' },
      { label: 'Late by', value: '38 min' },
    ]);
    expect(
      caseTimesRows(
        { promised: null, deliveredAt: '2026-11-21T00:46:00Z', handover: null },
        { reason: 'own-driver', staff: { name: 'Alex Kim', role: 'kitchen' } },
        nyClock,
      ),
    ).toEqual([{ label: 'Delivered', value: '7:46 pm · our own driver' }]);
  });
});

const minuteOf = (minutes: number) => new Date(Date.UTC(2026, 10, 29, 7, minutes)).toISOString();

describe('the urgent banner names the newest case (A70.6, acceptance U1)', () => {
  it('lists newest first and folds only the oldest into "and N more"', () => {
    const rows = urgentBannerRows([
      { caseId: 'old', at: minuteOf(0) },
      { caseId: 'b', at: minuteOf(10) },
      { caseId: 'c', at: minuteOf(20) },
      { caseId: 'accident-now', at: minuteOf(30) },
    ]);
    expect(rows.shown.map((row) => row.caseId)).toEqual(['accident-now', 'c', 'b']);
    expect(rows.more).toBe(1);
  });
});
