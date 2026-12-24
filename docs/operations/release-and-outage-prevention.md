# Releases and outages

This applies to work that changes, deploys or releases user-facing runtime
behavior or database schema. Customer behavior, not release bookkeeping, is the
approval signal.

## Release flow

A pull request deploys nothing, a push to `staging` deploys the staging Worker,
and a push to `main` deploys production. Each environment gets one ordinary
Cloudflare Worker deployment. GitHub workflow runs and Cloudflare's deployment
history are the release record; do not add release manifests, server release headers,
release locks or rollback scripts.

1. Keep one coherent change in one pull request targeting `staging`.
2. Pull-request CI runs `Checks` and the E2E suite against a local D1.
3. Merge to `staging` once those pass, and start read-only MCP and browser
   checks on staging as soon as it deploys.
4. Open or update the `staging` → `main` pull request. Promote only after the
   checks on that exact SHA and the customer checks pass.
5. After production deploys, repeat the affected read-only customer journeys.
   Any production action that writes or sends notifications uses an explicit
   canary identity.

Green CI is necessary but is not approval. A reproducible first-party failure
blocks promotion. Retry a failed verification job; do not redeploy a healthy
Worker to repeat browser checks.

The release owner may waive an incomplete check for one named release when
production already has a customer-facing regression and waiting would prolong
it. Record the impact, the waived checks and the post-deploy verification in the
promotion pull request. An override never waives a known reproducible failure,
migration safeguards or production data protections.

At the signed preview link cutover, previously shared preview links and their
browser cookies stop authorizing previews. Reopen the draft from its editor or
retrieve it through MCP to get the current preview link, then share that link
with reviewers. They can reopen it in a fresh browser while the draft stays
private.

## iOS API compatibility

Keep routes and response fields used by supported iOS builds working while
those builds are installed, including during App Review. Ship server changes
additively and use this sequence for a release that affects the native app.

Before promoting a change to a response the app reads, run `yarn ios:contract`
from a checkout beside the main one. It builds each `contract/<version>-<build>`
tag in `Blawby/blawby-ios-app` (tag each build uploaded to Apple) and its
`main`, and fails naming the build, endpoint and field a build cannot decode.

1. **Staging.** Run the affected authenticated checks in the existing deployed
   verification suite. Open each affected screen in the staging demo workspace
   using Simulator Debug builds from the exact source revisions of the oldest supported
   App Store build, the candidate, and each newer shipped
   build with a different API contract. Record the app versions, build numbers,
   source SHAs, candidate archive mapping and observed screen outcomes in the existing release PR. Fix failures
   before promoting the server.
2. **Production server.** Deploy the compatible server first. Repeat the
   affected read-only journeys against production in a Simulator build from
   the exact released source revision.
3. **App Store.** Once the iOS release is authorized, select **Automatically
   release this version** before submitting to App Review. During review,
   confirm a Simulator build from the supported released source still completes
   the affected production journeys. If that build has the update banner, verify the candidate
   does not trigger it during review. After release, verify the exact version
   is downloadable from the [Blawby App Store listing](https://apps.apple.com/us/app/blawby/id6823834381)
   in the storefront being checked. [Apple's release options](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/select-an-app-store-version-release-option)
4. **Simulator update behavior.** Exercise the candidate's banner in Simulator
   against Apple's real listing. If the listing is not newer than the candidate,
   use a locally older marketing-version build setting for this isolated check
   and record that setting alongside the candidate source revision. This is
   separate from the exact released-source compatibility checks above; a previous
   release is checked against its own dismissal behavior, not the candidate's.
   Confirm **Update available** appears and **Update** opens the canonical
   listing. Dismiss through the actual control and reopen the app. For a
   candidate with the seven-day reminder, verify persistence before the boundary
   and recurrence afterward; controlled app-process time is valid evidence.
   Do not change the host clock or edit persisted dismissal storage. The
   candidate's ordinary version and build must show no self-update prompt.
   After release, verify the listing's actual version availability separately,
   run the Simulator build from the exact newly released source, and repeat the
   affected production read-only journeys. Record the source, version/build
   settings and outcomes actually checked. Simulator does not install App Store
   binaries or prove production StoreKit transactions or distributor receipts;
   a physical iPhone is not a release prerequisite.
   iOS manages automatic updates on each device, and customers can manually
   update during a phased release. [Apple's update settings](https://support.apple.com/en-us/102629) · [Phased releases](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases)

5. **Minimum supported iOS version.** In the same server promotion checklist,
   when retiring or changing an API an installed build uses, first verify the
   replacement version is live and downloadable from the App Store in the
   affected storefronts. Then
   raise `IOS_MINIMUM_VERSION` in that environment's `wrangler.toml` vars to the
   replacement's marketing version and build, for example `"1.8.7 (51)"`.
   Raising this one value is the release step; no per-route change is needed.
   Empty disables the minimum. Never raise it for a build still in review.
   Requests carrying `X-Blawby-App-Version: 1.8.7 (51)` below the minimum get
   HTTP 426 `APP_UPDATE_REQUIRED`; web and MCP requests without the header are
   unaffected. Verify two unrelated API routes and the app's blocking update
   screen before promoting. Builds released before the header was added cannot
   be identified by this mechanism: retain the API contracts they use until
   those builds are no longer supported.

   The Expo app sends both headers on its API requests, on iPhone and Android, and
   opens its App Store listing from the update screen. Answers kept in an
   earlier shape for the Swift builds go only to versions below 2.0.0.

   Android sends `X-Blawby-App-Platform: android` and `X-Blawby-App-Version`
   with its Gradle `versionName (versionCode)`. It reads the workspace description
   for every business type. [Android app versioning](https://developer.android.com/studio/publish/versioning)

Retire an old route or field once supported builds no longer use it.

6. **New values in fields the app decodes.** Adding or changing a value in a
   field released builds decode as an enum (a role, a status, a calendar mode)
   is a breaking change for those builds: an unknown value fails the whole
   response. Before it ships, seed a business that carries the new value so
   `iOS contract` reads it as every supported build.

   A new workspace vertical is not such a change. The app reads each
   workspace's `workspace` description (its label and sections,
   `server/utils/workspace-description.ts`) and keeps no list of verticals. Add the
   vertical on the server and seed a business of it (`iOS contract` fails
   until one exists), then confirm in a current Simulator build that the
   workspace shows its label and sections.

## Queue and webhook cutover

A release that adds a Cloudflare queue creates it, and its dead-letter queue,
in both environments before the push that binds it: the deploy fails on a
missing queue. Airbnb sync and disconnect steps run on `blawby-airbnb-sync`
(`blawby-airbnb-sync-staging` on staging), one delivery at a time.

After the deploy, the `adopt-pending-work` step re-queues every pending
`airbnb_sync_jobs` row there. Check the `blawby-airbnb-sync` dead-letter queue
when qualifying a release that changes Airbnb synchronization.

The release that adds `business.created` to `EVENTS` puts the new owner's
request headers in that message. To go back to a Worker from before it, first
let the `EVENTS` queue empty: the older consumer rejects the message and writes
its body to the logs.

Zaraz pageview triggers in both platform and SaaS zones accept
`blawby_native_pageview`, which is excluded from general tracks. The collector
dispatches it after recording the pageview. Verify a consented pageview reaches
GA once.

## Verifying a release

Verification means completing what the customer came to do, up to the last
read-only step: opening a class shows a time to book, a dish shows its price and
photo, a legal service shows its page in the site's design. An empty state is a
failure unless the emptiness is the tenant's own data. Row counts, foreign-key
checks and typecheck are not customer journeys.

For tenant routes, check the final URL, tenant identity, copy, first-party
media, navigation and calls to action, console errors, failed first-party
requests, hydration errors and content that disappears after load. Check every
customer site a shared public change touches, and Blawby's own site, which is an
ordinary site on the platform template.

For an auth or MCP change, run the deployed flow end to end: OAuth discovery,
credentialed authorization with PKCE and token exchange, bearer-authenticated
`initialize` and `tools/list`, `get_workspace_context`, a tenant-scoped read,
and the affected write on local data. A rendered login page is not an auth
check. Use a real ChatGPT session only when the defect is about ChatGPT's tool
selection, attachments or host-provided arguments.

Writes, bookings and MCP mutations belong on local disposable data. Staging and
production checks stay read-only unless a canary is explicitly authorized.

## Schema changes

Create every D1 database with `--location wnam` and confirm Cloudflare reports
WNAM before binding or loading it.

WNAM is a region, not a site, and the Worker answers fastest beside its
database. Create four candidates with `--location wnam`, run `SELECT 1` against
each from a Worker and read `served_by_colo` in the result's `meta`. Keep one,
delete the others, and set the Worker's `[placement]` region to match. A
database in SJC pairs with `aws:us-west-1` (measured on staging2 on
2026-12-24). After the deploy, check that the `cf-placement` response header and
`served_by_colo` name the same site.

Change `server/db/schema.ts`, then run `yarn db:generate` for a forward
migration. Never edit a migration that a live database has applied. Deployment
runs `wrangler d1 migrations apply` before the Worker deploy. Run
`yarn lint:migrations`, `yarn lint:schema-drift` and `yarn test:migrations`
locally, then check schema drift and `PRAGMA foreign_key_check` on each deployed
database.

Never rebuild a referenced parent table with `DROP TABLE`: D1 may run
foreign-key actions during the rebuild. When a CHECK constraint on a referenced
table must change, either rebuild and drop every child first, or use a
replacement database.

A replacement database gets a new generated baseline and moves the previous
migrations to `migrations-history/<version>/`. Set `OLD_DB` and `NEW_DB` to the
old and replacement database names and `PRIVATE_DIR` to a private directory.
Wrangler requires the migration target in its config. In the local
`wrangler.toml`, add a temporary top-level entry with the replacement's name
and verified WNAM database ID:

```toml
[[d1_databases]]
binding = "DB_REPLACEMENT_MIGRATIONS"
database_name = "<replacement database name>"
database_id = "<replacement database ID>"
migrations_dir = "migrations"
```

Run `yarn wrangler d1 migrations apply DB_REPLACEMENT_MIGRATIONS --env= --remote`.
Remove the entry after migrations succeed and before the preflight or any
deployment. Leave the serving `DB` binding on `OLD_DB` through the initial
bulk load. Run the read-only preflight, keep its report, then bulk-load
`NEW_DB` by name while production continues serving reads and writes on
`OLD_DB`.

```bash
node --experimental-strip-types scripts/pull-production-snapshot.ts \
  --source "$OLD_DB" --out "$PRIVATE_DIR/preflight.sqlite"
node --experimental-strip-types scripts/pull-production-snapshot.ts \
  --production --source "$OLD_DB" --target "$NEW_DB" --out "$PRIVATE_DIR/initial.sqlite"
```

Before switching, finish the bulk load and its audits and have the deploy and
delta commands ready. Wait for the `blawby-events` and
`blawby-reservation-webhooks` queues to empty, then run
`npx wrangler queues pause-delivery <queue>` on both. Repoint the `DB` binding to
`NEW_DB` and deploy. As soon as old HTTP and cron invocations finish, run the
delta using the transformed bulk-load output. Verify that the old database
stays unchanged through the final capture.

```bash
node --experimental-strip-types scripts/pull-production-snapshot.ts \
  --production --source "$OLD_DB" --target "$NEW_DB" \
  --delta-from "$PRIVATE_DIR/initial.sqlite" --out "$PRIVATE_DIR/final.sqlite"
```

From the repoint until the final delta commits, the live Worker accepts reads
and writes on `NEW_DB` without rows written to `OLD_DB` since the initial read.
A new booking may be missing, a recently signed-in customer may need to sign
in again, and dates held by a recent booking may appear available. The window
starts when the binding is repointed and lasts at least about three minutes
at rehearsal scale. The delta's read and build took 185 seconds. Draining
old invocations, checking the destination, and committing the D1 batch add
time beyond that measurement. The bulk load alone took over ten minutes, so
writes missed by its read can already be at least ten minutes old at the
switch and remain absent from the live database until the delta commits.

The delta leaves `rate_limits` on the replacement as its Worker has written
them. For day counters in `analytics_summaries`, it adds only the old
database's increase since the initial copy, using the same unique key and
increment as the Worker. Analytics session rows and other inserts retain
strict collision checks. A conflicting insert aborts the whole batch. Apply a
delta once. Reapplying a committed delta can add the same increments again.

After the delta succeeds, run `npx wrangler queues resume-delivery <queue>` on
both queues. Delivering an event before its row arrives can fail. A paused
queue still receives and stores messages, which expire at the retention
period. [Pause and purge](https://developers.cloudflare.com/queues/configuration/pause-purge/)

For remaining changes, the delta prints the affected primary keys and paths to
`final.sqlite.payload.changes.sql` and `final.sqlite.payload.changes-check.sql`.
Review the first file privately. It can contain credentials. It updates only
columns changed on the source. If any row is missing or those columns differ
from the initial copy on the replacement, the entire reviewed batch fails.
Source deletions are listed separately.
After a successful delta, apply the approved updates and confirm them through
a separate read against the replacement's verified database ID (`NEW_DB_ID`):

```bash
(
  set -o pipefail
  for file in "$PRIVATE_DIR/final.sqlite.payload.changes.sql" "$PRIVATE_DIR/final.sqlite.payload.changes-check.sql"; do
    jq -Rs '{sql: .}' "$file" |
    curl --fail-with-body --silent --show-error \
      -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
      -H 'Content-Type: application/json' --data-binary @- \
      "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/d1/database/$NEW_DB_ID/query" |
    jq -e '.success and (.result | length > 0) and all(.result[]; .success and all(.results[]; .confirmed == 1))' || exit 1
  done
)
```

Every read-back row must report `confirmed = 1`. If a row has changed on the
replacement, review both versions before deciding which values to keep.

A production bulk load refuses a database the production Worker is already
serving or any database configured as `DB` in `wrangler.toml`. A bulk load is
sent as several files in order; if one fails,
the load stops and names it. Run it again with a new `--out` path, and a new
`--export` path if you gave one: the new load starts by clearing the database.
A failed source read, including HTTP 429, or a failed media audit before the
load can be rerun with the same source, target, and options. No remote rows
were written. Use fresh paths for any local artifacts already created.
A `--staging` load leaves out every business's webhook endpoints and the events
still to be sent to them.

A transfer carries each member's chosen Google busy calendars without a watch
channel; the transfer report lists any selection whose Google account is no
longer the member's, which is not carried. The deploy that repoints the binding
runs `adopt-pending-work`, whose business wake opens each business's channels.
After the delta load, run `node scripts/adopt-pending-work.mjs main` once more so
calendars the delta carried open theirs too.

Before dropping a table or writer, remove every runtime reader and writer, map
any records the canonical schema still needs, and fail on unmapped records
rather than discarding them. When a change turns a computed value into stored
rows, the same change ships what creates those rows and derives them for
existing data.

A change that deletes or moves a public route lists every retired path and what
answers it now. Retired paths are not redirected. Update the production
verification spec, the sitemap allowlist and any robots rule that named the
path.

Never reseed or hand-edit production to hide a renderer, routing or migration
bug. Fix the source.

## Incident recovery

1. Identify the environment, the broken routes or MCP operations, and the
   first-party failure.
2. Restore the last known-good Worker from Cloudflare's deployment history,
   without changing D1 data.
3. Re-open the affected customer journeys.
4. Land the source fix through `staging` and `main`.

## Handoff

Report what landed, where it deployed, which customer journeys were actually
exercised, and what remains unverified.
