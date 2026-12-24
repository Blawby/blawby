import { execFileSync } from 'node:child_process'
import type { FullConfig } from '@playwright/test'
import { seedE2e } from './seed.ts'

/** Local E2E starts from an empty migrated database; this builds its businesses. */
export default async function globalSetup(config: FullConfig) {
  if (process.env.PLAYWRIGHT_PREVIEW_URL) throw new Error('The E2E seed runs only against the local Worker; deployed checks use playwright.deployed.config.ts')
  const baseURL = config.projects[0]?.use.baseURL
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('The E2E seed runs only against a local Worker')
  const { tenants } = await seedE2e(baseURL)
  const { lodging, restaurant } = tenants
  // Category scores are guest-authored. Seed the stored reviews for the
  // browser fixture without invoking review invitations or sending email.
  // Ember & Slice has finished Stripe's hosted onboarding, which cannot run
  // here: its account is stored as Stripe's events keep it, still under review.
  const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
  execFileSync('corepack', ['yarn', 'wrangler', 'd1', 'execute', 'DB', '--local', '--yes', '--env', 'e2e',
    '--persist-to', `.wrangler/e2e-state-${new URL(baseURL).port}`, '--command', `
      -- The homes were there through every range Insights compares, not added today.
      UPDATE products SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-3 years')
        WHERE organization_id = ${quote(lodging.organizationId)} AND kind = 'stay';
      INSERT INTO stripe_connected_accounts (id, organization_id, stripe_account_id, country, livemode, status, card_payments_status, stripe_refreshed_at) VALUES
        ('seed-restaurant-connect', ${quote(restaurant.organizationId)}, 'acct_seed_restaurant', 'US', 0, 'pending_review', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      INSERT INTO reviews (id, organization_id, product_id, rating, content, status, original_review_date) VALUES
        ('quality-cabin-low', ${quote(lodging.organizationId)}, ${quote(lodging.products['cabin-01']!.id)}, 4,
          'The floors needed another pass.', 'approved', date(${quote(lodging.seedDay)}, '-1 day')),
        ('quality-cabin-high', ${quote(lodging.organizationId)}, ${quote(lodging.products['cabin-02']!.id)}, 5,
          'The cabin was spotless.', 'approved', date(${quote(lodging.seedDay)}, '-2 days')),
        ('quality-cabin-previous', ${quote(lodging.organizationId)}, ${quote(lodging.products['cabin-01']!.id)}, 5,
          'Everything was clean.', 'approved', date(${quote(lodging.seedDay)}, '-35 days')),
        ('quality-cabin-previous-earlier', ${quote(lodging.organizationId)}, ${quote(lodging.products['cabin-02']!.id)}, 5,
          'The cabin was clean.', 'approved', date(${quote(lodging.seedDay)}, '-36 days'));
      INSERT INTO review_category_ratings (review_id, category, rating) VALUES
        ('quality-cabin-low', 'cleanliness', 2),
        ('quality-cabin-high', 'cleanliness', 5),
        ('quality-cabin-high', 'accuracy', 5),
        ('quality-cabin-previous', 'cleanliness', 5),
        ('quality-cabin-previous-earlier', 'cleanliness', 5);
    `], { stdio: 'inherit' })
}
