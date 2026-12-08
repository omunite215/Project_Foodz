import 'server-only';
import { formatPrice } from '@/lib/format';
import { can } from '@/server/auth/roles';
import type { UserActor } from '@/server/auth/session';
import { type DbContext, runAs } from '@/server/db/context';
import { Cuisine, CouponType } from '@/server/db/enums';
import { forbidden, notFound } from '@/server/errors';
import { CAMPAIGN_PLACEMENTS, CAMPAIGN_STATUSES } from '@/server/modules/campaigns/schema';
import { STATUS_NAMES, PLACEMENT_WORDS } from '@/server/modules/campaigns/text';
import { countOpenCarts } from '@/server/modules/cart/open-carts';
import { inTurn } from '@/server/modules/promotions/in-turn';
import { stepUpFreshUntilFor } from '@/server/modules/staff/service';
import { menuClock, requireRead } from './directory';
import * as repo from './repo';
import { menuHasRoom, missingOf, oneOf, priceChangeFacts, stateOf } from './rules';
import { DISH_LIMITS, type DishChange, type DishImpact, type ImpactLine } from './schema';
import {
  flavorCartsWords,
  IMPACT_WORDS,
  inCampaignWords,
  line,
  MENU_FULL_WORDS,
  missingWords,
  notReadyWords,
  OPEN_CAMPAIGN_WORDS,
  openCartsWords,
  soldOutConfirmWords,
  wasOrderedWords,
} from './text';
import { type MenuClock, madeAsOf, soldOutViewOf } from './views';

/*
 * What a change does, before any button (F12.5 §5.7, design 4): the lines the dialog reads, its
 * questions (CP2's unpaid orders, CP6's old sold-out mark) and a refusal it would meet. Worked
 * out from `app_dish_facts` (counts row-level security hides from staff), the open carts (§7)
 * and the dish. Warnings never block; the write checks everything again.
 */

type CampaignStatus = keyof typeof STATUS_NAMES;
type Placement = keyof typeof PLACEMENT_WORDS;

interface FactCampaign {
  id: string;
  title: string;
  subtitle: string | null;
  placement: Placement;
  status: CampaignStatus;
  features: boolean;
  button: boolean;
  buttonHref: string | null;
  text: boolean;
  couponId: string | null;
  couponCode: string | null;
  couponCuisines: Cuisine[] | null;
  couponType: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY' | null;
  couponValue: number | null;
}

export interface DishFacts {
  ordered: number;
  favorites: number;
  unpaidOrders: { id: string; number: string }[];
  oldSlugs: string[];
  priceWords: string;
  campaigns: FactCampaign[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** `app_dish_facts`'s answer as typed facts; null when the caller may not read them. */
export function factsOf(raw: Record<string, unknown> | null): DishFacts | null {
  if (!raw) return null;
  return {
    ordered: Number(raw.ordered ?? 0),
    favorites: Number(raw.favorites ?? 0),
    unpaidOrders: list(raw.unpaidOrders).flatMap((order) =>
      isRecord(order) && text(order.id)
        ? [{ id: String(order.id), number: String(order.number) }]
        : [],
    ),
    oldSlugs: list(raw.oldSlugs).flatMap((slug) => (typeof slug === 'string' ? [slug] : [])),
    priceWords: text(raw.priceWords) ?? '',
    campaigns: list(raw.campaigns).flatMap((c) =>
      isRecord(c) && text(c.id)
        ? [
            {
              id: String(c.id),
              title: String(c.title),
              subtitle: text(c.subtitle),
              placement: oneOf(CAMPAIGN_PLACEMENTS, c.placement) ?? 'HOME_CAROUSEL',
              status: oneOf(CAMPAIGN_STATUSES, c.status) ?? 'draft',
              features: c.features === true,
              button: c.button === true,
              buttonHref: text(c.buttonHref),
              text: c.text === true,
              couponId: text(c.couponId),
              couponCode: text(c.couponCode),
              couponCuisines: Array.isArray(c.couponCuisines)
                ? c.couponCuisines.flatMap(
                    (cuisine: unknown) => oneOf(Object.values(Cuisine), cuisine) ?? [],
                  )
                : null,
              couponType: oneOf(Object.values(CouponType), c.couponType),
              couponValue: typeof c.couponValue === 'number' ? c.couponValue : null,
            },
          ]
        : [],
    ),
  };
}

export async function dishFactsIn(ctx: DbContext, dishId: string): Promise<DishFacts | null> {
  return factsOf(await repo.dishFacts(ctx, dishId));
}

/** Live and scheduled campaigns are what customers see now or soon. */
const showing = (campaign: FactCampaign) =>
  campaign.status === 'live' || campaign.status === 'scheduled';

const statusWords = (campaign: FactCampaign) => STATUS_NAMES[campaign.status] ?? campaign.status;

const campaignLink = (campaign: FactCampaign) => ({
  href: `/admin/campaigns/${campaign.id}`,
  words: OPEN_CAMPAIGN_WORDS,
});

const slugOfHref = (href: string | null) => /^\/menu\/([a-z0-9-]+)/.exec(href ?? '')?.[1] ?? null;

/** "$5", "20%", or null for free delivery (A125.2's code line). */
function offOf(campaign: FactCampaign): string | null {
  if (campaign.couponValue === null) return null;
  if (campaign.couponType === 'PERCENT') return `${campaign.couponValue}%`;
  if (campaign.couponType === 'FIXED') {
    return campaign.couponValue % 100 === 0
      ? `$${campaign.couponValue / 100}`
      : formatPrice(campaign.couponValue);
  }
  return null;
}

interface ImpactInputs {
  dish: repo.DishRecord;
  photos: repo.PhotoRecord[];
  facts: DishFacts;
  onMenuCount: number;
  onMenuInCuisine: number;
  otherSpecialsOnMenu: number;
  names: Map<string, string>;
  roles: Map<string, string>;
  openCarts: number | null;
  flavorCarts: Map<string, number | null>;
  stepUpFresh: boolean;
  clock: MenuClock;
}

/** §5.7's lines for one change; pure, so the writes can answer IMPACT_CHANGED with them. */
export function impactOf(change: DishChange, inputs: ImpactInputs): DishImpact {
  const { dish, facts, clock } = inputs;
  const state = stateOf(dish);
  const lines: ImpactLine[] = [];
  const named: DishImpact['campaigns'] = [];
  const name = (campaign: FactCampaign, how: DishImpact['campaigns'][number]['how']) => {
    if (!named.some((n) => n.id === campaign.id && n.how === how)) {
      named.push({
        id: campaign.id,
        title: campaign.title,
        statusWords: statusWords(campaign),
        how,
      });
    }
  };
  let refusal: DishImpact['refusal'] = null;
  let percentChange: number | null = null;
  let largeChange = false;
  let stepUpRequired = false;
  let soldOutQuestion: DishImpact['soldOutQuestion'] = null;
  let openCarts: DishImpact['openCarts'] = null;
  const cartsLine = () => {
    openCarts =
      inputs.openCarts === null
        ? null
        : {
            count: inputs.openCarts,
            windowMinutes: 30,
            words: openCartsWords(inputs.openCarts, dish.title),
          };
    return line('carts', openCartsWords(inputs.openCarts, dish.title));
  };
  const missing = () =>
    missingOf(
      dish,
      inputs.photos.map((photo) => ({
        position: photo.position ?? 0,
        decorative: photo.decorative,
        alt: photo.alt,
        madeAs: madeAsOf(photo),
        credited: photo.creditSource !== null,
      })),
      inputs.otherSpecialsOnMenu,
    ).map((fact) => ({ field: fact.field, words: missingWords(fact) }));

  switch (change.kind) {
    case 'price': {
      const from = dish.priceCents;
      const to = change.priceCents;
      const facts2 = priceChangeFacts(from, to);
      percentChange = facts2.percent;
      largeChange = facts2.large;
      stepUpRequired = facts2.cut && dish.publishedAt !== null && !inputs.stepUpFresh;
      if (state === 'hidden') {
        lines.push(line('hidden-price', IMPACT_WORDS.priceHidden(dish.title, to)));
      } else {
        lines.push(line('site', IMPACT_WORDS.priceSite(dish.title, from, to)));
        lines.push(line('checkout', IMPACT_WORDS.priceCarts(from, to)));
      }
      const numbers = facts.unpaidOrders.map((order) => order.number);
      if (numbers.length > 0) {
        lines.push(line('unpaid', IMPACT_WORDS.priceUnpaid(dish.title, from, numbers)));
      }
      lines.push(line('placed', IMPACT_WORDS.pricePlaced));
      if (state === 'on') lines.push(cartsLine());
      for (const campaign of facts.campaigns.filter((c) => c.text)) {
        const part = campaign.title.includes(facts.priceWords) ? 'title' : 'subtitle';
        lines.push(
          line(
            'campaign-text',
            IMPACT_WORDS.priceInCampaign(campaign.title, part, from),
            'warning',
            campaignLink(campaign),
          ),
        );
        name(campaign, 'text');
      }
      break;
    }
    case 'hide': {
      lines.push(line('site', IMPACT_WORDS.hideSite));
      lines.push(line('carts', IMPACT_WORDS.hideCarts(dish.title)));
      lines.push(cartsLine());
      lines.push(line('placed', IMPACT_WORDS.hidePlaced));
      if (facts.favorites > 0) {
        lines.push(line('favorites', IMPACT_WORDS.hideFavorites(facts.favorites)));
      }
      for (const campaign of facts.campaigns.filter((c) => c.features && showing(c))) {
        const where = PLACEMENT_WORDS[campaign.placement]?.short ?? '';
        lines.push(
          line(
            'campaign-features',
            IMPACT_WORDS.hideFeatured(campaign.title, where, statusWords(campaign)),
            'warning',
            campaignLink(campaign),
          ),
        );
        name(campaign, 'features');
      }
      for (const campaign of facts.campaigns.filter((c) => c.button && showing(c))) {
        lines.push(
          line(
            'campaign-button',
            IMPACT_WORDS.hideButton(
              slugOfHref(campaign.buttonHref) ?? dish.slug,
              campaign.title,
              dish.title,
            ),
            'warning',
            campaignLink(campaign),
          ),
        );
        name(campaign, 'button');
      }
      lines.push(line('order-again', IMPACT_WORDS.hideOrderAgain));
      lines.push(line('kitchen-sheet', IMPACT_WORDS.hideKitchen));
      const numbers = facts.unpaidOrders.map((order) => order.number);
      if (numbers.length > 0) {
        lines.push(line('unpaid', IMPACT_WORDS.hideUnpaid(dish.title, numbers), 'warning'));
      }
      break;
    }
    case 'put-back': {
      if (facts.favorites > 0) {
        lines.push(line('favorites', IMPACT_WORDS.backFavorites(facts.favorites)));
      }
      lines.push(line('site', IMPACT_WORDS.backSite(facts.oldSlugs.length)));
      for (const campaign of facts.campaigns.filter((c) => c.button && showing(c))) {
        lines.push(
          line(
            'campaign-button',
            IMPACT_WORDS.backButton(campaign.title),
            'info',
            campaignLink(campaign),
          ),
        );
        name(campaign, 'button');
      }
      const soldOut = soldOutViewOf(dish, inputs.names, inputs.roles, clock);
      if (soldOut && !soldOut.beforeToday) {
        lines.push(
          line(
            'sold-out',
            IMPACT_WORDS.backSoldOut(
              soldOut.byName,
              soldOut.since ? new Date(soldOut.since) : null,
              clock.zone,
              clock.now,
            ),
            'warning',
          ),
        );
      } else if (soldOut) {
        soldOutQuestion = {
          soldOutAt: soldOut.since ?? clock.now.toISOString(),
          byName: soldOut.byName,
          words: soldOutConfirmWords(dish.title),
        };
      }
      refusal = readiness(dish.title, missing(), inputs.onMenuCount);
      break;
    }
    case 'put-on': {
      lines.push(line('site', IMPACT_WORDS.onPrice(dish.priceCents)));
      lines.push(
        line('position', IMPACT_WORDS.onPosition(dish.cuisine, inputs.onMenuInCuisine + 1)),
      );
      lines.push(line('available', IMPACT_WORDS.onAvailable));
      if (dish.isSpecial) lines.push(line('special', IMPACT_WORDS.onSpecial));
      if (inputs.photos.length === 0) {
        lines.push(line('no-photo', IMPACT_WORDS.onNoPhoto, 'warning'));
      }
      if (dish.flavors.length === 0) {
        lines.push(line('no-flavors', IMPACT_WORDS.onNoFlavors, 'warning'));
      }
      refusal = readiness(dish.title, missing(), inputs.onMenuCount);
      break;
    }
    case 'delete': {
      if (facts.favorites > 0) {
        lines.push(line('favorites', IMPACT_WORDS.deleteFavorites(facts.favorites)));
      }
      for (const campaign of facts.campaigns.filter((c) => c.features && !showing(c))) {
        lines.push(
          line(
            'campaign-features',
            IMPACT_WORDS.deleteCampaign(campaign.title, statusWords(campaign)),
            'info',
            campaignLink(campaign),
          ),
        );
        name(campaign, 'features');
      }
      lines.push(line('free-names', IMPACT_WORDS.deleteNames(dish.slug, facts.oldSlugs.length)));
      if (state === 'on') lines.push(line('leaves-menu', IMPACT_WORDS.deleteOnMenu, 'warning'));
      const blocking = facts.campaigns.filter((c) => showing(c) && (c.features || c.button));
      if (facts.ordered > 0) {
        refusal = {
          code: 'DISH_WAS_ORDERED',
          words: wasOrderedWords(dish.title, facts.ordered),
        };
      } else if (blocking.length > 0) {
        refusal = {
          code: 'DISH_IN_CAMPAIGN',
          words: inCampaignWords(
            dish.title,
            blocking.map((c) => ({ title: c.title, statusWords: statusWords(c) })),
          ),
        };
        for (const campaign of blocking) name(campaign, campaign.features ? 'features' : 'button');
      }
      break;
    }
    case 'category': {
      if (change.to === dish.cuisine) break;
      if (state === 'on') {
        lines.push(line('position', IMPACT_WORDS.categoryEnd(dish.title, change.to)));
      }
      for (const campaign of facts.campaigns.filter((c) => c.features)) {
        const cuisines = campaign.couponCuisines ?? [];
        const off = offOf(campaign);
        if (
          campaign.couponCode &&
          off &&
          cuisines.includes(dish.cuisine) &&
          !cuisines.includes(change.to)
        ) {
          lines.push(
            line(
              'code-coverage',
              IMPACT_WORDS.categoryCode(
                campaign.couponCode,
                off,
                dish.cuisine,
                dish.title,
                change.to,
              ),
              'warning',
              campaignLink(campaign),
            ),
          );
          name(campaign, 'code');
        }
        lines.push(
          line(
            'campaign-features',
            IMPACT_WORDS.categoryFeatured(campaign.title, dish.title),
            'info',
            campaignLink(campaign),
          ),
        );
        name(campaign, 'features');
      }
      break;
    }
    case 'flavors':
    default: {
      if (change.kind !== 'flavors') break;
      for (const flavor of change.removed) {
        lines.push(line('carts', IMPACT_WORDS.flavorCarts(flavor, dish.title), 'warning'));
        lines.push(line('carts', flavorCartsWords(inputs.flavorCarts.get(flavor) ?? null)));
      }
      if (change.renamed.length > 0) {
        lines.push(line('carts', IMPACT_WORDS.flavorRenamed, 'warning'));
        for (const rename of change.renamed) {
          lines.push(line('carts', flavorCartsWords(inputs.flavorCarts.get(rename.from) ?? null)));
        }
      }
      break;
    }
  }

  return {
    dishId: dish.id,
    change,
    lines,
    unpaidOrders: change.kind === 'hide' || change.kind === 'price' ? facts.unpaidOrders : [],
    openCarts,
    percentChange,
    largeChange,
    stepUpRequired,
    soldOutQuestion,
    campaigns: named,
    refusal,
  };
}

function readiness(
  title: string,
  missing: { field: string; words: string }[],
  onMenuCount: number,
): DishImpact['refusal'] {
  if (missing.length > 0) return { code: 'NOT_READY', words: notReadyWords(title), missing };
  if (!menuHasRoom(onMenuCount)) return { code: 'MENU_FULL', words: MENU_FULL_WORDS.menu };
  return null;
}

/** The impact inside a transaction; the open-cart counts and the code window come from outside. */
export async function impactIn(
  ctx: DbContext,
  clock: MenuClock,
  dishId: string,
  change: DishChange,
  outside: { stepUpFresh: boolean },
): Promise<DishImpact> {
  const dish = await repo.findDish(ctx, dishId);
  if (!dish) throw notFound('That dish');
  const facts = await dishFactsIn(ctx, dishId);
  if (!facts) throw forbidden();
  const photos = await repo.findLivePhotos(ctx, [dish.id]);
  const all = await repo.findAllDishes(ctx);
  const onMenu = all.filter((d) => d.onMenu);
  const names = await repo.staffNames(ctx, [dish.soldOutById]);
  const roles = await repo.staffRoles(ctx, [dish.soldOutById]);
  const dishCarts =
    change.kind === 'price' || change.kind === 'hide'
      ? await countOpenCarts(dish.id, undefined, clock.now)
      : null;
  const flavors =
    change.kind === 'flavors'
      ? [...change.removed, ...change.renamed.map((rename) => rename.from)].slice(
          0,
          DISH_LIMITS.flavorsMax * 2,
        )
      : [];
  const flavorCarts = new Map<string, number | null>(
    await inTurn(
      flavors,
      async (flavor) => [flavor, await countOpenCarts(dish.id, flavor, clock.now)] as const,
    ),
  );
  return impactOf(change, {
    dish,
    photos,
    facts,
    onMenuCount: onMenu.length,
    onMenuInCuisine: onMenu.filter((d) => d.cuisine === dish.cuisine && d.id !== dish.id).length,
    otherSpecialsOnMenu: onMenu.filter((d) => d.isSpecial && d.id !== dish.id).length,
    names,
    roles,
    openCarts: dishCarts,
    flavorCarts,
    stepUpFresh: outside.stepUpFresh,
    clock,
  });
}

/** Whether a fresh code window covers a price cut now (F5's 10 minutes). */
export async function stepUpFresh(actor: UserActor, now: Date): Promise<boolean> {
  if (actor.isDemo) return false;
  const until = await stepUpFreshUntilFor(actor, now);
  return until !== null && until > now;
}

export async function getDishImpact(
  actor: UserActor,
  input: { dishId: string; change: DishChange },
  now = new Date(),
): Promise<DishImpact> {
  requireRead(actor);
  // A price change's and a delete's impact belong to whoever may make them (§11); the demo
  // admin reads every impact.
  if (input.change.kind === 'price' && !can(actor.role, { menu: ['update-price'] })) {
    throw forbidden();
  }
  if (input.change.kind === 'delete' && !can(actor.role, { menu: ['delete'] })) throw forbidden();
  const clock = await menuClock(now);
  const fresh = input.change.kind === 'price' ? await stepUpFresh(actor, now) : false;
  return runAs(actor, (ctx) =>
    impactIn(ctx, clock, input.dishId, input.change, { stepUpFresh: fresh }),
  );
}
