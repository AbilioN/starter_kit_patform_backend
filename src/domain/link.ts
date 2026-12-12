/**
 * A person's relationship with one business, as the platform knows it. The
 * CRM owns the relationship; the level only decides what the platform shows
 * and whether it mints a portal token (only at `client`).
 *
 * Transitions: an inquiry or an accepted invitation sets `interested` but
 * never lowers a `client` (an `ended` relationship becomes interested again);
 * `relationship.became_client` sets `client`; `relationship.ended` sets
 * `ended`. They are applied as single SQL statements in `application/links.ts`
 * so a webhook and a request landing together cannot undo each other.
 */
export const LINK_LEVELS = ['interested', 'client', 'ended'] as const;
export type LinkLevel = (typeof LINK_LEVELS)[number];
