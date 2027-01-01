# Blawby

[Blawby](https://blawby.com) runs the website, bookings, payments and messaging
for restaurants, experience operators, law firms and lodging hosts, managed from
the dashboard or from ChatGPT and Claude through one MCP service. Lodging includes
homes, nightly availability and prices, direct stay bookings and guest messaging.

Open source under [AGPL-3.0](LICENSE).

If Blawby is useful to you, [star the repo](https://github.com/Blawby/blawby). It helps
other people find it.

- **Report a bug or request a feature:** [open an issue](https://github.com/Blawby/blawby/issues/new/choose).
  Assistants filing for a user can prefill the form; see the field ids in
  [.github/ISSUE_TEMPLATE](.github/ISSUE_TEMPLATE).
- **Account, billing or private data:** [blawby.com/help](https://blawby.com/help).
- **Security:** [SECURITY.md](SECURITY.md).
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md).

Nuxt 5 nightly + Nitro 3 + Cloudflare Workers + D1. Nuxt serves public tenant websites, marketing, docs and web authentication. Nitro serves the Expo web build at `/dashboard`. The app in `apps/blawby` renders the shared screens in `apps/dashboard` (see `DESIGN.md`, "Where screens are built").

**Package manager: yarn only.** Never npm or pnpm.

---

<!-- mcp-disclosure -->
## What an assistant can change

Connected assistants such as Claude can read and change data within your permissions. Check the workspace, recipients and amounts before approving a change. Your assistant’s settings determine when it asks for confirmation.

**Send messages** — Send or schedule guest replies, booking notices, agreements, newsletters, invitations and team or order updates. Automatic replies can reach people later. Delivered messages cannot be recalled.

**Publish and change public information** — Publish now or schedule content on your website and connected channels. Changes to listings, prices, stock, availability and checkout options can reach customers immediately.

**Delete or replace data** — Remove pages, posts, products, files, translations and records, or cancel scheduled messages and publications. Replacing a list can remove items you leave out. Some deletions are permanent.

**Payments and refunds** — Send a Stripe payment link, end a membership or record payments, deposits and refunds made elsewhere. On a monthly plan with automatic payments, recording or deleting an offline payment can change what Stripe collects and trigger a charge on the saved card for a balance due now. To issue a refund, use the dashboard.

**Change access** — Invite or remove teammates, change roles, assign homes and jobs, change calendar connections or share conversation history with new group members. Ending a membership can end customer access.

**Change spending** — Manage Google and Meta ads. Enabling campaigns or changing budgets can increase ad spend. Changing the number of live homes can affect your subscription bill.

<details><summary>Tools by action</summary>

**Send messages**

`cancel_product_booking`, `complete_task`, `confirm_product_booking`, `create_inquiry`, `create_message_template`, `create_product_booking`, `create_task`, `delete_booking_deposit_entry`, `fulfill_order`, `invite_organization_member`, `mark_order_ready`, `move_stay`, `publish_post`, `publish_website`, `record_booking_deposit`, `reject_product_booking`, `request_money`, `request_product_booking_change`, `resend_scheduled_guest_message`, `schedule_guest_reply`, `send_article_broadcast`, `send_booking_agreement`, `send_discord_message`, `send_message`, `set_booking_deposit`, `skip_task`, `submit_guest_review`, `update_home_team`, `update_message_template`, `update_product`, `update_product_booking`, `update_task`

**Publish and change public information**

`block_dates`, `cancel_product_booking`, `confirm_product_booking`, `create_blog_author`, `create_blog_post`, `create_collection`, `create_location`, `create_product`, `create_product_booking`, `create_product_session`, `create_qa`, `create_redirects`, `create_site_page`, `delete_blog_post`, `delete_channel_post`, `delete_collection`, `delete_media_asset`, `delete_post`, `delete_product`, `delete_qa`, `delete_redirect`, `delete_resource_localization`, `delete_seasonal_rule`, `delete_shipping_zone`, `delete_site_page`, `move_stay`, `open_dates`, `publish_airbnb_listing`, `publish_post`, `publish_website`, `put_resource_localization`, `reject_product_booking`, `request_product_booking_change`, `save_media_attachment`, `save_seasonal_rule`, `save_shipping_zone`, `set_consultation_mode`, `set_inventory`, `set_media`, `set_member_busy_calendars`, `set_member_scheduling`, `set_pickup`, `set_product_publication`, `set_stay_nights`, `submit_guest_review`, `sync_airbnb_listings`, `update_article_category`, `update_blog_post`, `update_career_job`, `update_collection`, `update_home_accessibility`, `update_home_rooms`, `update_location`, `update_media_asset`, `update_member_public_profile`, `update_menu`, `update_organization_language`, `update_organization_settings`, `update_post`, `update_product`, `update_product_booking`, `update_product_session`, `update_qa`, `update_site_page`

**Delete or replace data**

`block_dates`, `cancel_scheduled_guest_message`, `cancel_scheduled_publication`, `delete_article_category`, `delete_blog_post`, `delete_booking_deposit_entry`, `delete_channel_post`, `delete_collection`, `delete_media_asset`, `delete_message_template`, `delete_organization_language`, `delete_post`, `delete_product`, `delete_qa`, `delete_redirect`, `delete_resource_localization`, `delete_seasonal_rule`, `delete_shipping_zone`, `delete_site_page`, `delete_stay_payment`, `open_dates`, `remove_organization_member`, `save_media_attachment`, `save_shipping_zone`, `send_booking_agreement`, `set_home_turnover_checklist`, `set_media`, `set_product_agreement_template`, `set_stay_nights`, `update_blog_post`, `update_collection`, `update_google_ads_keywords`, `update_home_rooms`, `update_location`, `update_organization_settings`, `update_product`, `update_site_page`, `upsert_google_ads_sitelinks`

**Payments and refunds**

`cancel_membership`, `cancel_product_booking`, `delete_booking_deposit_entry`, `delete_stay_payment`, `record_booking_deposit`, `record_stay_payment`, `reject_product_booking`, `request_money`, `set_booking_deposit`, `update_product_booking`

**Change access**

`cancel_membership`, `cancel_organization_invitation`, `create_task`, `invite_organization_member`, `remove_organization_member`, `set_member_busy_calendars`, `start_conversation`, `update_conversation_group`, `update_home_team`, `update_organization_member_role`, `update_product_booking`, `update_task`

**Change spending**

`add_google_ads_keywords`, `assign_google_ads_campaign_budget`, `create_google_ads_ad_group`, `create_google_ads_responsive_search_ad`, `create_google_ads_search_campaign`, `create_meta_ads_campaign`, `create_product`, `delete_product`, `duplicate_google_ads_search_campaign`, `set_product_publication`, `sync_airbnb_listings`, `update_google_ads_ad_group`, `update_google_ads_campaign`, `update_google_ads_conversion_action`, `update_google_ads_keywords`, `update_google_ads_responsive_search_ad`, `update_location`, `update_meta_ads_campaign`, `update_product`, `upsert_google_ads_sitelinks`

</details>
<!-- /mcp-disclosure -->

[See which tools can perform each action](https://blawby.com/docs/mcp-tool-reference).

## Scripts

| Command | What it does |
|---|---|
| `yarn dev` | Nuxt development server with HMR and locally emulated Cloudflare bindings at `http://localhost:3000`. |
| `yarn local:setup` | Reset local Wrangler state and migrate an empty local D1. |
| `yarn local:seed` | Build the synthetic E2E businesses in the running local Worker. |
| `yarn dev:worker` | Build and run the production-like Worker locally with Wrangler at `http://localhost:3000`. |
| `yarn dev:worker:start` | Run the existing `.output` Worker build locally without rebuilding it. |
| `yarn build` | Production build → `.output/` |
| `yarn db:generate` | Generate a new `migrations/*.sql` file from `server/db/schema.ts` |
| `yarn drizzle:check` | Verify `server/db/schema.ts` hasn't drifted from the live D1 schema |
| `yarn stripe:listen` | Forward Stripe webhooks to localhost (local dev only) |
| `yarn canary:prod` | Production-safe authenticated browser canary (read-only checks). |
| `yarn canary:notifications` | Production provider-level email/WhatsApp notification canary. |

---

## Local setup

```bash
corepack yarn install
cp .env.example .env        # then fill in the application secrets
corepack yarn local:setup   # empty local D1 at the current migration
corepack yarn dev           # http://localhost:3000; leave it running
```

In a second terminal:

```bash
corepack yarn playwright install chromium   # once
corepack yarn local:seed
```

Use the exact Node version in `.nvmrc`. `.env` is the single local
configuration for Nuxt, Wrangler, setup scripts and E2E tests; if an older
checkout has `.dev.vars`, move its values into `.env` and delete it, because
Wrangler skips `.env` when `.dev.vars` exists.

In a shallow checkout, fetch the released dashboard revision before running
`yarn test:d1` so the Today test can load the installed build's decoders locally.

```bash
git fetch --no-tags --depth=1 origin "$(cat tests/ios-contract/dashboard-revision)"
```

The standalone Expo app (`apps/blawby`) needs `EXPO_PUBLIC_API_BASE_URL` (the
API it signs in to; EAS sets it per profile in `apps/blawby/eas.json`) on the
command that builds and serves it, for example
`EXPO_PUBLIC_API_BASE_URL=https://staging.blawby.com npx expo run:ios` (or
`run:android`) from `apps/blawby`.
Its screens resolve routes with `shared/`, and Metro can keep serving an old copy
after you edit it: restart Metro with `--clear`.

`local:seed` builds the same synthetic businesses Playwright uses
(`tests/e2e/seed`) through the app's own boundaries: Better Auth, provisioning,
MCP tools and editor uploads. Run `local:setup` again before reseeding, and
after a new migration baseline. No production data reaches a developer machine.

Sign in at `/login` as `platform-admin@playwright.example` with `E2E_PASSWORD`
from `config/development-auth-fixtures.ts`. That admin owns every seeded
business:

| Business | Dashboard | Website |
| --- | --- | --- |
| Ember & Slice | `/dashboard/ember-slice-demo` | `demo.localhost:3000` |
| Clayhouse Studio | `/dashboard/clayhouse-studio` | `clayhouse.localhost:3000` |
| Harbor Legal Aid | `/dashboard/harbor-legal-aid` | `harbor-legal.localhost:3000` |
| Cove Cabins (16 homes) | `/dashboard/cove-cabins` | `cove-cabins.localhost:3000` |

`yarn dev` is the editing loop. Work on the realtime inbox under
`yarn dev:worker`: Nitro's dev server cannot upgrade the inbox WebSocket.
`yarn dev:worker:start` restarts the last build without rebuilding.

Stop a server by its port, never by process name; several worktrees can run
their own server at once:

```bash
lsof -ti tcp:3000 | xargs kill
```

On macOS, raise the file limit if the dev server runs out of handles:
`ulimit -n 65536`.

Yarn accepts new package releases only after 30 days. For an urgent reviewed
security fix, `corepack yarn up <package>@<fixed-version> --no-time-gate` and
record the advisory in the pull request. Dependency patches live in `patches/`
and are applied by Yarn's `patch:` protocol on every install.

---

## Tests

Before pushing:

```bash
corepack yarn quality && corepack yarn test:unit && corepack yarn test:d1 && corepack yarn test:migrations && corepack yarn test:mcp
```

When the MCP tool surface changes, regenerate and commit the catalog:

```bash
corepack yarn mcp:catalog:write
```

`corepack yarn chatgpt:submission` writes the OpenAI app submission file when
you submit to OpenAI; it is not committed.

The E2E suite starts its own Worker on `PLAYWRIGHT_PORT` (default 3000) with its
own local D1, seeds it, and signs in as the fixtures:

```bash
PLAYWRIGHT_PORT=3107 corepack yarn test:e2e tests/e2e/<file>.spec.ts --project=chromium
```

Cloudflare Images credentials exist only in production. Outside it, uploads and
social cards that need Cloudflare Images answer 503 by design.

---

## Deployment

Deployment follows the branches in `.github/workflows/ci.yml`:

1. Pull requests run `Checks` and the `E2E` suite against a local Worker and a
   local D1 seeded with synthetic businesses. Nothing is deployed for a pull
   request, and no production data is read.
2. Pushes to `staging` run `Checks`, then deploy the staging Worker, apply
   staging migrations, and run read-only MCP and tenant rendering against
   staging itself.
3. Pushes to `main` run `Checks`, then deploy the production Worker, apply
   production migrations, and run read-only production browser verification.

During an incident, use Cloudflare's deployment history to restore the last
known-good production deployment without changing D1 data. Then land the source
fix through `staging` and `main`.

Production secrets live in Cloudflare → Workers & Pages → blawby → Settings →
Variables. `CRON_SECRET` protects internal scheduled endpoints:

```bash
openssl rand -base64 32
yarn wrangler secret put CRON_SECRET
```

Real-send production canaries (auth OTP, notification email and WhatsApp) run
only on demand, from the `Production Real-Send Canaries` workflow.

Schema and database releases follow
[release-and-outage-prevention.md](docs/operations/release-and-outage-prevention.md).

---

## Schema

`server/db/schema.ts` is the only schema source of truth; `migrations/` holds
generated output. Hand-written migrations are prohibited.

---

## Stripe (local)

```bash
yarn stripe:listen
```

Copy the `whsec_...` signing secret it prints into `.env` as
`STRIPE_WEBHOOK_SECRET`. Connected accounts use a separate Accounts v2
thin-event destination and signing secret; see
[Stripe Connect](https://docs.stripe.com/connect).
