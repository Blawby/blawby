# Releases and outages

This applies to work that changes, deploys or releases user-facing runtime
behavior or database schema. Customer behavior, not release bookkeeping, is the
approval signal.

## Release flow

A pull request deploys nothing, a push to `staging` deploys the staging Worker,
and a push to `main` deploys production. Each deploy first redeploys the code
already live with the new build's files, then deploys the new code, so a page
from either version finds its scripts in both
([version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)).
When a release changes a binding, the placement, the compatibility settings or
a Durable Object migration, the first deploy is skipped with a warning in the
job, and pages loaded while that release reaches every location (about 40 s)
can fail to load their scripts. GitHub workflow runs and Cloudflare's deployment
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
Expo uploads are built from this repository: add each one, with the commit it was
built from, to `EXPO_BUILDS` in `tests/ios-contract/released-builds.spec.ts`.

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

A release that changes the Channex events Blawby takes (`CHANNEX_WEBHOOK_EVENTS`)
brings every registered webhook into line after its deploy, staging first.
Channex sends the events in each webhook's `event_mask`. The property webhook
takes precedence only when the global webhook has the same callback URL.
With [different callbacks](https://docs.channex.io/api-v.1-documentation/webhook-collection/update-webhook-api),
the same event can reach both staging and production. Check the target account,
each connected property and the callback before applying a change.
Each Worker calls one Channex account: `CHANNEX_BASE_URL` in `wrangler.toml`
names it, and the Worker's own secrets `CHANNEX_API_KEY` and
`CHANNEX_WEBHOOK_SECRET` hold its key and the value its webhooks send. CI
passes neither. The release operator runs the command with the same two values:

```sh
CHANNEX_API_KEY=<staging.channex.io key> CHANNEX_WEBHOOK_SECRET=<staging Worker secret> \
  corepack yarn channex:webhook --env staging --apply
CHANNEX_API_KEY=<app.channex.io key> CHANNEX_WEBHOOK_SECRET=<production Worker secret> \
  corepack yarn channex:webhook --env production --apply
```

Each environment registers a global webhook in its account so newly connected
homes can receive their first booking. The command also reconciles active
property webhooks with the same callback URL. It refuses an account with an
active webhook for any other callback, in check mode and with `--apply`: that
account's events also reach another environment.

Run each again without `--apply` and verify that every scope reports `unchanged`.
List each account's webhooks (`GET /webhooks`) and confirm that they are active.
Check a delivery in Channex and the resulting reservation, message, review or
listing status in the intended workspace.

Blawby acknowledges a booking revision only after it lands on a connected home.
A revision for a property with no enabled home answers 200 `not_acknowledged`.
[Its revision stays in the feed](https://docs.channex.io/api-v.1-documentation/bookings-collection),
Channex sends `non_acked_booking` after 30 minutes, and connecting the home
loads its reservations again. Messages, reviews and change requests for such a
property are ignored. Connecting the home imports its conversations and
reviews. None of these answers fails the delivery:
[a webhook whose oldest unresolved failure is 72 hours old is deactivated](https://docs.channex.io/api-v.1-documentation/webhook-collection/update-webhook-api),
and every home in the account loses its events.

The release that adds `business.created` to `EVENTS` puts the new owner's
request headers in that message. To go back to a Worker from before it, first
let the `EVENTS` queue empty: the older consumer rejects the message and writes
its body to the logs.

Before rolling back to a consumer that skips existing assignment posts, let
the current consumer drain queued and retried `jobs.changed` and `stay.changed`
events. The older consumer can acknowledge a post while its cleaner email
remains pending. Pause `EVENTS`, confirm in-flight deliveries have finished
and check the dead-letter queue. In the active database, check the affected
posts' `guest_thread_deliveries` by `message_id`, with `channel = 'email'` and
`purpose = 'owner_alert'`. Confirm provider IDs for accepted sends and review
any skips or failures. If a receipt remains pending, keep the older consumer
off the queue and resolve the delivery with a compatible Worker.

Zaraz pageview triggers in both platform and SaaS zones accept
`blawby_native_pageview`, which is excluded from general tracks. The collector
dispatches it after recording the pageview. Verify a consented pageview reaches
GA once.

## Channex account cutover

Production still runs the Worker version that calls Channex staging and
routes listed homes to Channex production through the `CHANNEX_PRODUCTION_ROUTE`
secret. The release that removes that routing (#2870) calls only the account
in `CHANNEX_BASE_URL`, `https://app.channex.io/api/v1`. The production deploy
job stops at "Require the staged Channex account", before it changes anything,
while the latest production Worker version still binds
`CHANNEX_PRODUCTION_ROUTE` or lacks `CHANNEX_API_KEY` or
`CHANNEX_WEBHOOK_SECRET`. No production release can go out until this
cutover is done.

An operator starts from a checkout containing this change, with
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from `.env`. Run steps 1
and 2 in check mode and stop at the first error. The production repairs
begin after the comparisons in step 2. Step 5 uses the normal release workflow.

Cloudflare cannot return a secret, so start from the operator's own copy of the
`CHANNEX_PRODUCTION_ROUTE` JSON. Its `api_key` is the Channex production key
and its `webhook_secret` is the value Channex production's webhook already
sends. Those two values become the production Worker's `CHANNEX_API_KEY` and
`CHANNEX_WEBHOOK_SECRET`. Do not use production's current
`CHANNEX_WEBHOOK_SECRET`: it belongs to the staging.channex.io webhook, and
every delivery from Channex production would fail with 401. If the route copy
is lost, read the secret from the `x-channex-webhook-secret` header of
production's webhook in Channex production. `GET /webhooks` returns each
webhook's `headers`. Use the working production API key already on hand, or
issue one in Channex production's web app if needed. Never choose a new secret
during the cutover: Channex does not retry a 401. The route copy also identifies
the inquiries and prepared imports to reconcile and is required for rollback.

Set up a Bash shell once. Keep the operator's route copy in a private
`route.json`. `chall` lists paginated Channex collections with the Worker's
own reader (`channexList`), and `ch` reads one path with `channexRequest`.

```sh
set -eo pipefail
umask 077
read -rsp 'Channex production API key: ' CHANNEX_APP_KEY
printf '\n'
: "${CHANNEX_APP_KEY:?Enter the Channex production API key}"
export CHANNEX_APP_KEY
read -rsp 'Channex production webhook secret: ' CHANNEX_APP_WEBHOOK_SECRET
printf '\n'
: "${CHANNEX_APP_WEBHOOK_SECRET:?Enter the secret the production webhook sends}"
chall() { node --experimental-strip-types --import ./tests/unit/support/register-aliases.mjs --input-type=module -e '
  import { channexList } from "./server/integrations/channex/client.ts"
  const [path, query] = process.argv[1].split("?")
  const env = { CHANNEX_BASE_URL: "https://app.channex.io/api/v1", CHANNEX_API_KEY: process.env.CHANNEX_APP_KEY }
  console.log(JSON.stringify(await channexList(env, path, process.argv[2], Object.fromEntries(new URLSearchParams(query)))))' "$1" "$2"; }
ch() { node --experimental-strip-types --import ./tests/unit/support/register-aliases.mjs --input-type=module -e '
  import { channexRequest } from "./server/integrations/channex/client.ts"
  const env = { CHANNEX_BASE_URL: "https://app.channex.io/api/v1", CHANNEX_API_KEY: process.env.CHANNEX_APP_KEY }
  console.log(JSON.stringify(await channexRequest(env, process.argv[1])))' "$1"; }
d1() { corepack yarn wrangler d1 execute DB --remote --json --command "$1" |
  jq -ce '.[0].results | if type == "array" then . else error("Expected D1 query results") end'; }
node -e 'const z = require("node:zlib"); const r = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  const all = [r, ...(r.transfers ? JSON.parse(z.inflateRawSync(Buffer.from(r.transfers, "base64"))) : [])]
  console.log(JSON.stringify({ group_id: r.group_id, property_ids: all.flatMap(t => t.property_ids),
    inquiries: all.flatMap(t => t.inquiries), imports: all.flatMap(t => t.imports ?? []) }))' < route.json > route-ids.json
```

### 1. Read the destination account

```sh
for kind in property:properties room_type:room_types rate_plan:rate_plans; do
  chall "/${kind#*:}" "${kind%%:*}" | jq -c 'map(.id)' > "app-${kind#*:}.json"; done
chall /channels channel | jq -c 'map({id, group_id: .relationships.group.data.id})' > app-channel-groups.json
jq -c 'map(.id)' app-channel-groups.json > app-channels.json
ch /groups | jq -ce '.data | map({id, properties: (.relationships.properties.data | map(.id))})' > app-group-properties.json
jq -c 'map(.id)' app-group-properties.json > app-groups.json
chall /webhooks webhook | jq '[.[] | {id, callback: .attributes.callback_url, global: .attributes.is_global, active: .attributes.is_active}]'
```

Production's global webhook (`https://blawby.com/api/integrations/channex/webhook`)
must be listed, active, and the only active callback. Then check its secret
without changing it:

```sh
CHANNEX_API_KEY="$CHANNEX_APP_KEY" CHANNEX_WEBHOOK_SECRET="$CHANNEX_APP_WEBHOOK_SECRET" corepack yarn channex:webhook --env production
```

Every scope must report `unchanged`. A reported difference or another callback
stops the cutover until it is understood.

### 2. Compare every stored Channex ID

Run the four D1 reads one at a time. Each selects a few columns from one
dedicated Channex integration table, without joins or subqueries. They cover
every stored row for comparison, so there is no row limit.

```sh
d1 "SELECT organization_id, product_id, property_id, room_type_id, rate_plan_id, enabled, import_stage FROM product_channel_mappings WHERE provider = 'channex'" > d1-mappings.json
d1 "SELECT organization_id, group_id FROM channex_groups" > d1-groups.json
d1 "SELECT id, organization_id, status, channel_id, setup_property_id FROM channex_connections" > d1-connections.json
d1 "SELECT organization_id, product_id, listing_id, channel_id, enabled FROM product_airbnb_listings" > d1-listings.json
jq -n --slurpfile m d1-mappings.json --slurpfile p app-properties.json --slurpfile r app-room_types.json --slurpfile t app-rate_plans.json \
  '$m[0] | map(select((.property_id != null and (.property_id | IN($p[0][]) | not)) or (.room_type_id != null and (.room_type_id | IN($r[0][]) | not))
    or (.rate_plan_id != null and (.rate_plan_id | IN($t[0][]) | not))))' > missing-mappings.json
jq -n --slurpfile g d1-groups.json --slurpfile a app-groups.json '$g[0] | map(select(.group_id | IN($a[0][]) | not))' > missing-groups.json
jq -n --slurpfile c d1-connections.json --slurpfile l d1-listings.json --slurpfile a app-channels.json --slurpfile p app-properties.json \
  '{connections: ($c[0] | map(select((.channel_id != null and (.channel_id | IN($a[0][]) | not)) or (.setup_property_id != null and (.setup_property_id | IN($p[0][]) | not))))),
    listings: ($l[0] | map(select(.channel_id | IN($a[0][]) | not)))}' > missing-channels.json
jq -n --slurpfile c d1-connections.json --slurpfile g d1-groups.json --slurpfile a app-channel-groups.json '
  [$c[0][] | select(.status == "connected") as $connection
    | select(any($g[0][]; .organization_id == $connection.organization_id
        and (.group_id | IN($a[0][] | select(.id == $connection.channel_id) | .group_id))) | not)]' > mismatched-channel-groups.json
```

- An enabled row in `missing-mappings.json` stops the cutover. That home's
  inventory is not in Channex production, so it would stop syncing.
- A disabled row there is a home whose sync is already off, still pointing
  at Channex staging. Step 3 releases it.
- A row in `missing-groups.json` is a business whose group is in Channex
  staging. With no enabled mapping, step 3 deletes the row, and the
  business's next connection creates its group in Channex production. A
  business with an enabled mapping in a missing group must be reconciled in
  step 3 before staging the secrets.
- A `connected` row in `missing-channels.json` stops the cutover. Any
  other connection row there is an expired or unfinished sign-in in Channex
  staging, and step 3 deletes it. Its admin starts the sign-in again. An
  enabled listing there stops the cutover too. A disabled one is released
  with its home.
- A row in `mismatched-channel-groups.json` stops the cutover. Blawby checks
  the channel's actual Channex group on status, import and disconnect.

Each business needs a group of its own. Use the [groups collection](https://docs.channex.io/api-v.1-documentation/groups-collection)
membership to list every property in each group that the group's own business
does not record. That includes another
business's homes in a shared group, prepared imports (`route-ids.json`
`imports`) and anything provisioned before Blawby mapped it. Deleting a
business force-deletes every property in its group. It refuses only for one
another business records in D1, so a shared group must be split before step 4.

```sh
jq -n --slurpfile g d1-groups.json --slurpfile a app-group-properties.json \
  --slurpfile m d1-mappings.json --slurpfile c d1-connections.json '
  [($m[0][] | {organization_id, property_id}), ($c[0][] | {organization_id, property_id: .setup_property_id})]
  | map(select(.property_id != null)) as $recorded
  | [$g[0][] as $stored | $a[0][] | select(.id == $stored.group_id) as $group
      | {organization_id: $stored.organization_id, group_id: $group.id,
         unrecorded: [$group.properties[] | select(IN($recorded[] | select(.organization_id == $stored.organization_id) | .property_id) | not)],
         shared: (any($g[0][]; .group_id == $group.id and .organization_id != $stored.organization_id)
           or any($recorded[]; .organization_id != $stored.organization_id and (.property_id | IN($group.properties[]))))}]' > group-comparison.json
```

### 3. Repair production data (writes, by hand)

Finish in-flight Airbnb imports and disconnects, including any prepared import
you intend to keep, while the old route serves them. Leave connected homes
enabled. Stop if a disabled home still has an active channel mapping.

The old Worker can still create new Channex staging inventory while its
replacement is being staged. Before continuing, enforce a pause on all
Channex connection, import, disconnect and deletion entry points, including
MCP and the OAuth completion route. Use [Cloudflare custom rules](https://developers.cloudflare.com/waf/custom-rules/)
for HTTP entry points and the existing [queue delivery pause](https://developers.cloudflare.com/queues/configuration/pause-purge/)
for `blawby-airbnb-sync`. Verify that affected mutations are blocked and no
queue delivery is in flight. Keep receiving the production Channex webhooks.
Stop if the pause cannot be verified. Maintain it until the new Worker serves
all production traffic.

A business whose group holds another business's homes gets a new group in
Channex production. Create it (`POST /groups` titled `Blawby <organization id>`),
move that business's properties into it in Channex's web app, and confirm
the retained channel belongs to that same group. If the channel still names
the old group, have Channex move it before changing `channex_groups.group_id`.
Repeat the group and channel comparisons afterwards.

If the stored group is missing but one existing production group already
contains all of the business's retained properties and channels, and contains
no property or channel from another business, use that existing group. Confirm
the ownership from the property and channel IDs in step 2 and confirm that no
other business records the destination group. Leave the homes and channels in
place. Read back the business's group and rerun the comparisons after the update.

```sql
UPDATE channex_groups SET group_id = '<verified production group>'
  WHERE organization_id = '<org>' AND group_id = '<missing group>';
```

A prepared import whose listing has no `product_airbnb_listings` row must not
stay in the group. The released code adopts an unrecorded property only when
its title and every detail match what the import sends. One with other details
stays beside the new property as a duplicate. If the listing was left
unimported before the pause, delete the prepared property in Channex
production (`DELETE /properties/<id>?force=true`).

Each statement is one `d1 "<statement>"` call. Read the row back after each one.

Release a disabled home from Channex staging. These are the statements that remove a home from channel
sync (`channel-connection.ts`, removing a home), without the Channex call. Its
conversations keep their timeline:

```sql
DELETE FROM product_airbnb_listings WHERE organization_id = '<org>' AND product_id = '<product>' AND enabled = 0;
DELETE FROM channel_night_pushes WHERE product_id = '<product>' AND provider = 'channex';
UPDATE product_channel_mappings SET import_stage = 'property', property_id = NULL, room_type_id = NULL, rate_plan_id = NULL, import_property = NULL, hosted_channels = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE organization_id = '<org>' AND product_id = '<product>' AND provider = 'channex' AND enabled = 0
    AND EXISTS (SELECT 1 FROM channel_threads t WHERE t.product_id = product_channel_mappings.product_id AND t.provider = 'channex');
DELETE FROM product_channel_mappings WHERE organization_id = '<org>' AND product_id = '<product>' AND provider = 'channex' AND enabled = 0
  AND NOT EXISTS (SELECT 1 FROM channel_threads t WHERE t.product_id = product_channel_mappings.product_id AND t.provider = 'channex');
```

Run the four statements in one `d1` call, separated by `;`. That home shows
as not connected. The host imports it again after the release, and Blawby
creates its property in Channex production.

Delete a business's Channex staging group and its stale sign-ins:

```sql
DELETE FROM channex_groups WHERE organization_id = '<org>' AND group_id = '<missing group>';
DELETE FROM channex_connections WHERE organization_id = '<org>' AND id = '<connection>' AND status <> 'connected';
```

Move each open inquiry to its thread in Channex production. For every
`route-ids.json` `inquiries` entry `{source_thread_id, ota_thread_id, property_id}`:

```sh
chall "/message_threads?filter[property_id]=<property_id>" message_thread | jq -r --arg ota '<ota_thread_id>' 'map(select(.attributes.ota_message_thread_id == $ota)) | map(.id)'
d1 "SELECT external_thread_id, conversation_id, moved_from_thread_id, external_booking_id FROM channel_threads WHERE provider = 'channex' AND (external_thread_id IN ('<source_thread_id>', '<destination>') OR moved_from_thread_id = '<source_thread_id>')"
```

- The source row has `moved_from_thread_id` already: the bridge readdressed
  it, so skip it.
- Exactly one destination thread and no row for it: run the statement below.
- No destination thread: Airbnb has not reopened that conversation in Channex
  production. Stop before staging the secrets. A reply from it fails with
  Channex's 404 until the destination exists.
- A row already exists for the destination: there are two conversations for
  one Airbnb thread. List it for the owner, who keeps both timelines.
  Nothing merges them automatically.

```sql
UPDATE channel_threads SET external_thread_id = '<destination>', moved_from_thread_id = external_thread_id, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE provider = 'channex' AND external_thread_id = '<source_thread_id>' AND external_booking_id IS NULL AND moved_from_thread_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM channel_threads WHERE provider = 'channex' AND external_thread_id = '<destination>');
```

Read the row back with the `SELECT` above. It must show the destination
address, `moved_from_thread_id` set to the source and the same
`conversation_id`. Then run steps 1 and 2 again. Resolve the missing inventory,
channel and group rows as directed above. No group may be shared or list an
unrecorded property, every retained channel must match its business's group,
and every open inquiry must have a verified destination before staging the secrets.

Rollback: before taking away the pause, confirm that the old route recognizes
the new stored group as its production group. Restore the former stored group
if it does not. A released home is reconnected by its host. A deleted group
is created again in Channex staging on the next connection. A readdressed
inquiry is one the route's bridge would have readdressed itself.

### 4. Stage the production account (not deployed)

No other production deploy, upload or secret change may run between this step
and step 5. [`wrangler versions secret`](https://developers.cloudflare.com/workers/wrangler/commands/#versions-secret-put)
creates a new version with the changed secrets, and the deployed version keeps
running. The next upload inherits the latest version's secrets.

```sh
corepack yarn wrangler deployments status   # note the deployed version id: the rollback target
printf %s "$CHANNEX_APP_KEY" | corepack yarn wrangler versions secret put CHANNEX_API_KEY --message "Channex cutover: staged"
printf %s "$CHANNEX_APP_WEBHOOK_SECRET" | corepack yarn wrangler versions secret put CHANNEX_WEBHOOK_SECRET --message "Channex cutover: staged"
corepack yarn wrangler versions secret delete CHANNEX_PRODUCTION_ROUTE --message "Channex cutover: staged"
```

Read back with `corepack yarn wrangler versions list --json` (the newest
version) and `corepack yarn wrangler versions view <id> --json | jq '[.resources.bindings[] | select(.name | startswith("CHANNEX")) | {name, type}]'`.
That shows `CHANNEX_API_KEY` and `CHANNEX_WEBHOOK_SECRET` with no
`CHANNEX_PRODUCTION_ROUTE`, and `wrangler deployments status` still shows
the noted version at 100%.

Rollback: create the previous values again as the newest version.
`CHANNEX_API_KEY` is the staging.channex.io key. `CHANNEX_WEBHOOK_SECRET` is
the header that the staging.channex.io webhook for blawby.com sends
(`GET /webhooks` there returns it). `CHANNEX_PRODUCTION_ROUTE` is the
operator's route copy. The deployed version never changed.

### 5. Release

Merge `staging` into `main` as for any release. "Require the staged Channex
account" passes and the deploy uploads this code on the staged secrets.
`wrangler.toml` sets `CHANNEX_BASE_URL` with the same version. Read back the
deployed version's bindings: `CHANNEX_BASE_URL` is `https://app.channex.io/api/v1`
and there is no `CHANNEX_PRODUCTION_ROUTE`. Confirm the new version serves
100% of traffic before lifting the HTTP pause and resuming queue delivery.

Rollback: `corepack yarn wrangler rollback <noted version id>`. A version carries
its own secrets ([rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)),
so that restores the staging.channex.io URL, its key and the route together.
Confirm with `wrangler versions view` and do step 4's rollback so the next
upload does not inherit the staged secrets. Step 3's repairs stay.

### 6. Webhooks after the release

```sh
CHANNEX_API_KEY="$CHANNEX_APP_KEY" CHANNEX_WEBHOOK_SECRET="$CHANNEX_APP_WEBHOOK_SECRET" corepack yarn channex:webhook --env production
```

It must report `unchanged`. Resolve any difference before changing the
staging account's webhooks.
Then deactivate production's webhook in the staging.channex.io account
(`PUT /webhooks/<id>` with `is_active: false`, or in Channex's web app). Production no longer reads
that account, and staging cannot register while it is active. Have staging's
`CHANNEX_API_KEY` and `CHANNEX_WEBHOOK_SECRET` available before deactivating it.
With those values in the environment, run `corepack yarn channex:webhook --env staging`,
review the changes, run it with `--apply`, and check again without `--apply`.

Rollback: re-activate the staging.channex.io webhook before step 5's rollback.

### 7. Verify on production

For the business with connected homes, use an explicitly authorized canary
for checks that write or send a message:

- Channex production's webhook log shows 200 responses.
- The connected home's new booking revision leaves the feed after Blawby
  acknowledges it. Check `ch '/booking_revisions/feed?filter[property_id]=<property_id>'`.
- A new Airbnb booking or change lands on its home's calendar.
- A host reply in an open inquiry and in a reservation reaches Airbnb.
- A calendar change appears on the Airbnb listing.
- Vrbo setup opens against app.channex.io for one home.
- Workers logs show no `CHANNEL_GROUP_NOT_FOUND` for that business.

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

### Replacement database prerequisites

A replacement database gets a new generated baseline and moves the previous
migrations to `migrations-history/<version>/`. Set `OLD_DB` and `NEW_DB` to the
old and replacement database names and `PRIVATE_DIR` to an existing private
directory. Use the same directory for all `--out` paths. Use Node 24,
run `yarn install`, and have `jq` available. Load the existing credential
names from `.env`. Wrangler also receives the same account ID under its
CLI environment variable.

```bash
export CF_ACCOUNT_ID="$(node --env-file=.env -p 'process.env.CF_ACCOUNT_ID || ""')" \
  CLOUDFLARE_API_TOKEN="$(node --env-file=.env -p 'process.env.CLOUDFLARE_API_TOKEN || ""')"
: "${CF_ACCOUNT_ID:?}" "${CLOUDFLARE_API_TOKEN:?}" "${OLD_DB:?}" "${NEW_DB:?}" "${PRIVATE_DIR:?}"
export CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"
```

### Cutover sequence

1. **Create and migrate the replacement.** Keep the deployed binding on `OLD_DB`.
   Run `yarn wrangler d1 create "$NEW_DB" --location wnam` for a new replacement.
   Run `yarn wrangler d1 info "$NEW_DB" --env= --json` and confirm its region is
   `WNAM` and its ID belongs to the intended replacement. Stop if either
   differs.

   In the local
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
   bulk load.

   Check that the migration command succeeds and that the temporary binding
   has been removed. Stop and fix any migration failure before proceeding.

2. **Preflight.** Use a fresh output path. Continue only when the transfer says
   preflight passed. On an existing path, choose a fresh path. On a failed
   capture or audit, resolve the failure and rerun.

   ```bash
   node --experimental-strip-types scripts/pull-production-snapshot.ts \
     --source "$OLD_DB" --out "$PRIVATE_DIR/preflight.sqlite"
   ```

3. **Bulk load.** After preflight passes, run:

   ```bash
   node --experimental-strip-types scripts/pull-production-snapshot.ts \
     --production --source "$OLD_DB" --target "$NEW_DB" --out "$PRIVATE_DIR/initial.sqlite"
   ```

   Confirm the script prints a new comparison path and set `EARLIER` to it.
   The load invalidates the previous comparison before clearing the replacement.
   If a file fails, complete a fresh bulk load before any pre-switch catch-up.

4. **Catch up before the switch.** Run the command until it carries few rows.
   After each success set `EARLIER` to the new printed path.

   ```bash
   node --experimental-strip-types scripts/pull-production-snapshot.ts \
     --production --source "$OLD_DB" --target "$NEW_DB" \
     --pre-switch --delta-from "$EARLIER" --out "$PRIVATE_DIR/catch-up.sqlite"
   ```

   If D1 explicitly refused a pre-switch batch, rerun the same command with the
   same `EARLIER` and `--out`. The failed run's pending snapshot, manifest, and
   payload remain for inspection. The script creates a fresh run directory and
   keeps using the last confirmed comparison.

   Use recovery in either of these cases:

   - The apply response was lost or a rerun hit a unique-key failure. Keep
     `EARLIER` set to the last confirmed path and set `PENDING` to the candidate
     printed by the original run, before the retry.
   - An older bulk load left no confirmation. Set both `EARLIER` and `PENDING`
     to the older **transformed replacement snapshot** that was loaded.

   Run this while the replacement is unbound. The command compares the candidate
   with the replacement and confirms its existing path only when the schema
   and all table contents match. If neither the last confirmed copy nor the
   pending copy matches, complete a fresh bulk load. Use the printed path as
   `EARLIER` after recovery.

   ```bash
   node --experimental-strip-types scripts/pull-production-snapshot.ts \
     --production --source "$OLD_DB" --target "$NEW_DB" \
     --pre-switch --delta-from "$EARLIER" --out "$PRIVATE_DIR/catch-up.sqlite" --recover "$PENDING"
   ```

5. **Hold delivery and make the last pre-switch read.** Once the replacement
   has a confirmed comparison, run:

   ```bash
   for queue in blawby-events blawby-reservation-webhooks blawby-airbnb-sync; do
     npx wrangler queues pause-delivery "$queue" || break
     npx wrangler queues info "$queue" || break
   done
   ```

   Confirm each command printed that delivery was paused. Check the pause
   state for all three queues in the Cloudflare dashboard, and use the consumer invocation traces in
   Cloudflare Workers Observability to check that every delivery that was
   active when paused has completed. Keep accepting user writes. If you cannot
   confirm the drain, keep delivery paused and stop the switch. Run step 4
   once more and update `EARLIER`. Proceed only when its output shows zero
   sends due within 30 minutes and the earliest pending send is still at least
   30 minutes away. Otherwise let the sends finish and repeat the read.
   [Pause and purge](https://developers.cloudflare.com/queues/configuration/pause-purge/)

6. **Repoint and drain the old Worker.** Set `PROMOTION_PR` to the approved
   staging-to-main PR that repoints `DB`. Merge it with
   `gh pr merge "$PROMOTION_PR" --merge`. Use
   `gh run list --workflow CI --branch main` to find that merge's workflow,
   then `gh run watch "$DEPLOY_RUN" --exit-status` to verify deployment.
   Check the active version in `yarn wrangler deployments status --env=`.
   In Workers Observability, check that the old version has stopped receiving
   traffic and that its outstanding HTTP and cron invocation traces have
   completed. If the deployment fails or you cannot confirm the drain, keep
   queues held and stop before the final apply. Because this merge repoints
   `DB`, the deploy job does not redeploy the old code with the new files first
   and says so in a warning: pages loaded in the following ~40 s can fail to
   load their scripts
   ([version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)).

7. **Apply final inserts.** With the old invocations drained and the queues
   held, run:

   ```bash
   node --experimental-strip-types scripts/pull-production-snapshot.ts \
     --production --source "$OLD_DB" --target "$NEW_DB" \
     --final --delta-from "$EARLIER" --out "$PRIVATE_DIR/final.sqlite"
   ```

   Confirm the accepted binding and check the applied, already applied, and
   refused counts. On a refusal, keep delivery held and go to step 8. On an
   HTTP or API error, fix that error and rerun with the same comparison and
   private output directory. Preserve the applied log.

8. **Reconcile and check the held queues.** Run the review commands below
   with the printed paths and database ID. Check every reason and the writer
   table before proceeding. Apply reviewed scheduled-message changes before
   the printed due time. If any outcome remains unresolved, keep delivery held.

9. **Queue adoption.** After reconciliation, run
   `node scripts/adopt-pending-work.mjs main` with delivery still held.
   Confirm it reports that work was queued on `blawby-events`. If it fails,
   fix the reported error before resuming delivery.

10. **Resume delivery.** Once all checks pass and adoption is queued, run
    `npx wrangler queues resume-delivery <queue>` for each of the three
    queues. Check their state with `npx wrangler queues info <queue>` and
    check for successful consumer invocations. If a resume fails, fix the
    reported queue error before declaring the cutover complete.

### Final insert and review checks

The script verifies the selected mode against the deployed production
Worker's D1 binding before reading the source and again before applying.
`--pre-switch` requires a non-serving target, and `--final` requires the
serving target.

The fifth rehearsal's final pass sent 117 requests for 84 late rows in
32.0 seconds, with a median request time of 264 ms. Plan for about 125
seconds to read the old database, 64 seconds to transform and audit the
copy, and 0.4 seconds per late row to apply. The pre-switch run took 198
seconds, and recovery of an older snapshot without a confirmation took
130.9 seconds. Add any time needed to drain old invocations. A
booking, night claim, or session written on the old database after the last
pre-switch read can be absent on the live database until its insert applies.
A visitor whose session spans the switch may count twice that day.

Page views recorded on the old database after the last pre-switch read are
not carried. The final catch-up also leaves out rate-limit counters.

Each unlogged row makes one insert request. Each constraint refusal adds one
read to check for an exact match, so a final pass for N unlogged rows makes
N to 2N requests after capture and verification. A booking's insert, its
webhook cleanup and the booking's own events share one request. The script checks the worst case against
the 1,200-request five-minute limit, accounting for its direct API requests and
the remaining quota Cloudflare reports. The quota is shared with other use of
the same account or user. [Cloudflare API rate limits](https://developers.cloudflare.com/fundamentals/api/reference/limits/)

Only SQLite constraint failures enter the refusal file. Any other API error
stops the run at that row and prints the HTTP status and body when available.
Fix the reported error and rerun the same command. Keep the private applied
log beside the review files. Reruns skip logged rows even if the live row was
later deleted. An unlogged row that matches on read-back counts as already
applied. The run exits non-zero if it records any refusals.

To apply a single refusal after resolving its cause, set `REFUSED`,
`APPLIED_LOG`, and `NEW_DB_ID` to the paths and replacement ID printed by
the script. Set `ROW_NUMBER` to the reviewed line number (starting at 1).
A confirmed replay adds the row to the applied log. A booking request
includes its event cleanup and the booking's own events.

```bash
(
set -euo pipefail
umask 077
: "${REFUSED:?}" "${APPLIED_LOG:?}" "${NEW_DB_ID:?}" "${ROW_NUMBER:?}"
record=$(jq -sce --argjson n "$ROW_NUMBER" \
  'select($n >= 1) | .[$n - 1] | select(.status == "refused")' "$REFUSED")
result=$(jq -c '.request' <<<"$record" |
  curl --silent --show-error \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    -H 'Content-Type: application/json' --data-binary @- \
    "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/d1/database/$NEW_DB_ID/query")
if ! jq -e '.success and (.result | length > 0 and all(.[]; .success))' <<<"$result" >/dev/null; then
  printf '%s\n' "$result" >&2
  exit 1
fi
jq -c '[.table, .key]' <<<"$record" >> "$APPLIED_LOG"
)
```

Use the booking and night records in the summary to open each affected home
in the calendar. Both stays can be present on the same night. The calendar
flags the later claim as overbooked based on stored claim order. Give the
host both bookings and the date to resolve.

The live INSERT triggers have these effects during the final pass:

| Trigger | Effect |
| --- | --- |
| `search_index_conversations_insert`, `search_index_messages_insert`, `search_index_products_insert`, `search_index_product_stay_configs_insert`, `search_index_business_locations_insert`, `search_index_bookings_insert` | Index the inserted rows. The catch-up excludes search-index rows. |
| `reservation_webhook_insert` | Writes a new reservation-created event. The booking insert, removal of that generated event and the booking's own source events share one D1 batch, so the post-commit delivery cannot see the generated event and a refused booking leaves no event naming it. The source events carry their original delivery state. |
| `apply_invited_listing_access` | The invite trigger creates listing grants with a fresh `created_at`. Its corresponding source grants are refused on the existing key. Take no action on these invite-created grant refusals. |

Apply the reviewed changes and deletes **before the earliest pending due time
printed by the last pre-switch catch-up**. A message whose due time is edited
into the window during the window itself remains a risk. Set `REVIEW` and
`NEW_DB_ID` to the exact review file path and replacement ID printed by the
script. Each row has its own request. A parent delete
is refused while a referencing child remains.

```bash
(
: "${NEW_DB_ID:?}" "${REVIEW:?}"
failures=0
while IFS= read -r row; do
  key=$(jq -r '[.table, .key] | @tsv' <<<"$row")
  reply=$(jq -c '{sql}' <<<"$row" |
    curl --silent --show-error --write-out '\n%{http_code}' \
      -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
      -H 'Content-Type: application/json' --data-binary @- \
      "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/d1/database/$NEW_DB_ID/query") ||
    { printf '%s\t%s\n' "$key" 'D1 request failed; verify the live row' >&2; exit 1; }
  http_status=${reply##*$'\n'}
  result=${reply%$'\n'*}
  if ! jq -e --arg status "$http_status" '
    type == "object" and (
      (($status | startswith("2")) and .success == true)
      or ((($status | startswith("2")) or $status == "400") and
          (.errors | type == "array" and length > 0 and
           all(.[]; .code == 7500 and (.message | test("\\bSQLITE_CONSTRAINT(_[A-Z]+)*\\b")))))
    )' <<<"$result" >/dev/null; then
    printf '%s\tHTTP %s: %s\n' "$key" "$http_status" "$result" >&2
    exit 1
  fi
  if ! jq -e '.success and any(.result[]?.results[]?; has("reason") and .reason == null)' <<<"$result" >/dev/null 2>&1; then
    reason=$(jq -r 'first(.result[]?.results[]? | .reason // empty) // .errors[0].message // tostring' <<<"$result")
    printf '%s\t%s\n' "$key" "$reason" >&2
    failures=$((failures + 1))
  fi
done < "$REVIEW" || exit 1
test "$failures" -eq 0
)
```

For `replacement row changed`, compare both versions and resolve the change
through the owning workflow. For `replacement row missing`, check whether
the deletion was intentional before restoring anything. For `referencing
live child remains`, resolve each child before reconsidering the parent
delete.

For a booking UNIQUE refusal on `(organization_id, channel, channel_booking_id)`
or a message UNIQUE refusal on `dedupe_key`, use the reported live primary key
to open the booking or conversation on the live site. When it shows the
complete booking or conversation, keep the live row and discard the refused
source row and its refused dependants. A refused booking's events were refused
with it. For a FOREIGN KEY refusal, follow the
reported missing parent's table and source key to its refusal, including up
successive parent links. If there is no parent refusal to follow, check for
a live deletion before restoring anything. For any other UNIQUE refusal, compare the source
`row` and the reported `live` row by hand. Replay only after resolving the
collision or missing parent.

Durable Object alarms and cron continue to run throughout the switch. Review
the following before resuming ordinary operations:

| Writer | What to check in the window |
| --- | --- |
| Outbox alarm | It reads due rows in `scheduled_guest_messages`. The alarm does not drain immediate delivery receipts. Use the due-time check above and confirm delivery outcomes before the deadline. |
| Checkout alarm | It expires requests and advances installment work. Check bookings, holds and payment outcomes together. Keeping a live row does not undo a second provider operation. |
| Review alarm | It sends invitations and records delivery. Check invitation and delivery state before reissuing anything. |
| Retention alarm | It removes old telemetry, Stripe attribution intents and cache invalidations. Check reviewed inserts for expired rows. |
| Managed ad-spend alarm | It records and reports provider usage. Confirm the reported day against the provider before applying a conflicting row. |
| Channex availability alarm | It sends pending night changes. Check the channel state and pending sends alongside the live rows. |
| Calendar alarm | It enqueues calendar work on `blawby-events`. Keep that queue held through the final catch-up. |
| Busy-calendar alarm | It refreshes watches and busy times. Check the persisted watch, token and intervals together if a refresh ran on both databases. |
| Google Places cron | It updates location sync state, reviews and usage events. Check the provider refresh before reconciling a source row. |
| Reservation webhook cron | It marks activity entries enqueued and puts deliveries on the held reservation queue. Check for the same event in the queue before re-enqueuing a reviewed row. |

A production bulk load refuses a database the production Worker is already
serving, and refuses a target that the local Wrangler config binds as `DB`
in any environment. Catch-ups read only the Worker name from the local
`wrangler.toml`. The deployed production Worker decides whether the target
is serving, so either catch-up can run from a checkout that already binds
the replacement. A bulk load sends several files in order. If one fails, the load stops and names it.
Run it again with a fresh `--export` path if you gave one. The load invalidates the old comparison before clearing the database.
Complete a bulk reload before using another pre-switch catch-up.
A failed source read, including HTTP 429, or a failed media audit during
preflight leaves remote rows untouched. Rerun after correcting the failure.
Catch-ups skip the media URL audit and the local schema-generation command,
and still verify the data, schema and migration ledger. A preflight refuses existing `--out` and `--export` files before reading the source. Use fresh paths for artifacts you want to keep.
Staging refreshes always use the full `--staging` load. It leaves out every business's webhook endpoints and the events
still to be sent to them.

A transfer carries each member's chosen Google busy calendars without a watch
channel; the transfer report lists any selection whose Google account is no
longer the member's, which is not carried. The deploy that repoints the binding
queues adoption work. The post-reconciliation adoption in step 9 also includes
calendars carried by the final catch-up.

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

## Changing a business's payment fee method

Not run for any business yet. Each one needs the owner's approval by name, and
its own date.

Stripe [fixes who collects fees](https://docs.stripe.com/connect/accounts-v2/connected-account-configuration)
when a merchant account is configured, so a business moving between Standard and
Separate fee billing gets a second Stripe account. New payments go to the new
account. The earlier one stays connected with its own agreement: its refunds,
disputes, membership renewals, scheduled rent and late Stripe costs are handled
there. No charge is replayed or moved.

`yarn payments:account` does each step. Pass `--staging` or `--production`, and
that environment's `STRIPE_SECRET_KEY`: staging refuses a live key and
production a test one. Rehearse on staging first with a
business that takes test payments.

1. **Read what is open.** `--org <slug>` prints both sides without writing:
   Stripe's responsibilities and requirements, balance, payouts in transit, open
   disputes, invoices still to collect, memberships, rent autopay, saved
   payment methods, open checkouts, and the lines of the next Blawby invoice.
   Keep the output private. Agree a date with the business that avoids open
   checkouts and disputes needing a response. Check the known limits below
   against what it prints.
2. **Send the terms.** The Blawby Payments section of the Terms of Service must
   be published in the current version. An owner or admin of the business
   accepts it in writing for the new method. Keep when they did, with its
   time zone. Tell the business that customers
   with a saved card are asked for it again, and that memberships and rent
   autopay continue on the earlier account until each customer signs up again.
3. **Open the new account.** `--open <standard|separate> --email <contact>
   --origin https://blawby.com` creates it for the method the business is moving
   to and prints the onboarding link. The business completes verification
   itself. `--link <acct> --origin https://blawby.com` prints a new link when
   that one has expired. Payments still go to the current account.
4. **Prepare the account at Stripe.** Match the payment methods, Stripe Tax
   registrations, statement descriptor and payout schedule of the earlier
   account. These settings do not carry over.
5. **Move new payments.** `--move <acct> --fee-mode <standard|separate>
   --accepted-by <member email> --accepted-at <time>` asks Stripe for the account again and refuses
   one that is not ready, was opened for another business, or has other
   responsibilities. It then records the agreement and switches checkout in one
   write. Keep the printed `previous` account, which undoing needs, and its
   `retained_at`, when the move took effect.
6. **Check the first payment.** After a move to Standard, its Stripe charge has
   the 1.4% application fee and the next Blawby invoice gains no Payments fee
   for it. After a move to Separate, its charge has no application fee and the
   next invoice gains the Payments fee and Stripe fees for it. In both, check
   Earnings, the first payout, and a refund on a payment from the earlier
   account.
7. **Close the last metered period.** After a move to Standard, leave the
   Payments fee and Stripe fees prices on the subscription. Captures before
   `retained_at`, renewals on the earlier account and Stripe costs reported
   later still bill there, and without usage they bill nothing. Read the first
   command again after the period closes and compare its invoice with the
   payments taken before the move.

**Stop and undo.** To stop taking payments on the new account, run `--move
<acct>` with the `previous` account and no other option. It restores that
account and its agreement if Stripe still has it ready. Payments already taken
on the new account stay there and are serviced from it.

**Known limits.** Check each before a move:

- A rent autopay invitation the tenant has not answered was sent from the
  earlier account. Until the host stops it, asking that tenant for money fails.
  Have the host stop open invitations first, and invite again after the move.
- A business that moves to Standard, cancels its plan and subscribes again has
  no Payments fee price on the new subscription. Renewals still on a Separate
  earlier account then have nowhere to bill. Before a move, check for
  memberships and rent autopay on the Separate account and whether the business
  plans to cancel or change its subscription.
- Stripe restricting the earlier account is not shown in Blawby. Read its
  `card_payments` and `requirements` with the first command.
- Whether released iPhone and Android builds open the right account from "Open
  previous Stripe Dashboard" is unverified. Use the web dashboard for it.

## Incident recovery

1. Identify the environment, the broken routes or MCP operations, and the
   first-party failure.
2. Restore the last known-good Worker from Cloudflare's deployment history
   only if it supports the active D1 binding and schema without changing D1
   data. Check [queue compatibility](#queue-and-webhook-cutover) before the
   rollback. If the previous deployment requires the old database or schema,
   fix the Worker on the replacement so writes made after the switch stay live.
   Resume any paused queue after confirming the consumer is compatible.
3. Re-open the affected customer journeys.
4. Land the source fix through `staging` and `main`.

## Handoff

Report what landed, where it deployed, which customer journeys were actually
exercised, and what remains unverified.
