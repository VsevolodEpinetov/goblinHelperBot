/**
 * `adminKs` is a trusted delegate who may create and edit kickstarters but is
 * NOT staff: no delete, no other admin powers, and (rank 0) grants no
 * moderation rights. Admin ranks can do everything a delegate can.
 *
 * Mirrors the polls delegate pattern (see ../polls/constants.ts): a delegate
 * reaches the create/edit flow from the member hub, since they never see the
 * «Админка» hub where the admin entry lives.
 */
export const KS_DELEGATE_ROLES = ['adminKs'] as const;

/** Everyone allowed to create & edit kickstarters: the delegate plus admins. */
export const KS_MANAGER_ROLES = ['adminKs', 'admin', 'adminPlus', 'super'] as const;

/** A non-admin kickstarter delegate — used to decide the member-hub button. */
export function isKsDelegate(roles: readonly string[]): boolean {
  return roles.some((r) => (KS_DELEGATE_ROLES as readonly string[]).includes(r));
}

/** Anyone who may create or edit kickstarters (delegate or admin rank). */
export function isKsManager(roles: readonly string[]): boolean {
  return roles.some((r) => (KS_MANAGER_ROLES as readonly string[]).includes(r));
}

/**
 * Rough rubles→Stars rate for the price-entry hint ONLY (≈77⭐ per 100₽). Never
 * used in an actual charge — just guidance shown when an admin types a star
 * price. Tweak the number here if Telegram's rate drifts.
 */
export const STARS_PER_100_RUB = 77;

/** A one-line «100 ₽ ≈ N ⭐» orientation hint for star-price prompts. */
export function starsPriceHint(): string {
  return `💡 Ориентир: 100 ₽ ≈ ${STARS_PER_100_RUB} ⭐`;
}

/**
 * Telegram's caption limit for a photo message. A card longer than this can't
 * ride along as a caption and has to be sent as a separate text message.
 */
export const CAPTION_LIMIT = 1024;
