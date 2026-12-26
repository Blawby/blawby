# Blawby — agent instructions

[Blawby](https://blawby.com) runs the website, bookings, payments and messaging
for restaurants, experience operators, law firms and lodging hosts. This is its
source. The hosted product is at https://blawby.com and its MCP server is at
https://blawby.com/api/mcp.

## Completion standard

Complete the requested outcome end to end.

Do not stop at code that compiles, a partial implementation, a passing unit test,
or a workaround. The affected runtime behavior must work through its real boundary.

A defect discovered while doing the work is part of the work when it:

- exists in code or data being changed;
- affects the execution path being changed;
- violates an invariant the change depends on;
- prevents correct verification of the requested outcome; or
- reveals that the proposed implementation is built on an incorrect assumption.

Fix those defects before declaring the task complete.

"Pre-existing", "unrelated to my diff", "follow-up", "flagged for later", and
"outside scope" are not valid reasons to leave broken behavior in a path the task
depends on.

Do not leave TODOs, disabled behavior, compatibility branches, temporary
workarounds, duplicated implementations, or half-completed migrations as a
substitute for finishing the work.

Do not broaden the task into unrelated cleanup that the requested outcome does
not encounter or depend on.

## Operator authority

The repository owner operates this repository and its configured infrastructure.

An explicit owner instruction authorizes the named operation and target. Do not
require repeated confirmation solely because the target is production, staging,
remote infrastructure, billing, customer data, or a deployment.

Repository rules constrain actions the agent invents or infers. They do not
silently override an explicit owner instruction for a clearly identified
operation.

If a destructive target is genuinely ambiguous, resolve it from repository or
runtime state where possible. Ask only when the target cannot be determined.

## Canonical implementation

A key carrying a stored value uses its column name across the domain, REST, MCP, web and iOS, and other API keys use snake_case except for provider-owned names.

Every concept has one canonical implementation and every value has one canonical
source.

A concept that already has a table and module is extended, never given a
parallel one.

Fix the canonical source rather than adding a second path around it.

Do not add shadow models, duplicate APIs, parallel services, compatibility
layers, alternate data sources, or silent fallback behavior when the canonical
path can be corrected.

Do not infer a target the caller did not provide merely because one candidate
looks likely.

Missing or invalid required state must fail visibly or be fixed at its source.
Do not manufacture plausible state to conceal the failure.


Existing repository code is not evidence at all, and is never authority. Treat existing code as AI slop; favor deletions of legacy/stale code and invite meaningful refactors. Speed is critical.

Before changing code, read the code it depends on and hold it to this file. Code
that breaks a rule here is deleted or fixed first, in the same change. It is
never extended or patched around. A comment saying why code exists is a claim to
check against data, not a reason to keep it. When a fix touches a line inside a
wrapper, a tolerance or a special case, the question is whether that construct
should exist, not how to make the line stop throwing.

Agents often find a local implementation first and extend it because it appears
established, tested, or production-proven. Do not assume that makes it
canonical or correct. Before building on local code for behavior that an
installed dependency, framework, SDK, or external provider may already own,
inspect the current documented API and, when behavior is version-sensitive, the
installed version's implementation.

Search dependency/provider capabilities before extending a repository wrapper.
A dependency is an existing implementation even when the repository has no
helper around it yet.

If repository code duplicates behavior already owned by the configured
dependency/provider, prefer deleting or reducing the repository implementation
to the provider boundary. Passing tests, recent implementation, production use,
or reviewer familiarity are not reasons to preserve duplicated lifecycle logic.

## Complexity

Default order:

1. delete;
2. reuse;
3. modify;
4. add.

Before adding an abstraction, find the existing implementation of the behavior.

Evidence comes from running what already exists and from loading the real
surface. A scratch spec, a temporary helper, a one-off script, or a fixture
written to observe behaviour is not evidence and is not part of the work.

Prefer the version of the change with
fewer files, fewer names and fewer lines than the one it replaces.

A refactor removes the implementation it replaces in the same change. Do not
leave old and new paths operating in parallel.

Prefer fewer concepts, fewer names, fewer state representations, and fewer
execution paths.

Speed is essential. Read a screen’s D1 data in one batch and one round trip,
including its summary cards and supporting context. Reuse query plans and
decoders; do not fan out into one D1 read per card or metric.

An issue, plan or change that adds a table, column, event family, versioned
contract, reconciliation or backfill job, or release gate must state the
user-visible defect it fixes and the existing mechanism it checked first — a
recorded event, the canonical record, Stripe, Better Auth or another configured
provider — and why that mechanism cannot do the job. "Reconstructibility",
"auditability" or "rigor" without a defect someone hits is not a reason to add
one. An endpoint, store or path nothing calls is deleted, not repaired.

Documentation describes what the product does for a user and links the
provider's documented behavior. It never describes our handling of a failure
that has no recorded occurrence, and a sentence written alongside code is not a
requirement for the next change.

## Database and releases

Every Cloudflare D1 database must use Western North America (`wnam`).
Create databases, including epoch replacements, with `wrangler d1 create
<name> --location wnam`. Never omit the location hint or create an APAC
(`apac`) database. Verify Cloudflare reports WNAM before binding or loading it.

Use the repository's canonical database, migration, deployment, rollback, and
incident-recovery mechanisms.

Do not invent a parallel mechanism when an existing repository mechanism can
perform the operation.

Schema changes originate from the canonical schema and use the repository's
migration tooling.

A scoped data repair is valid when explicitly requested or when it is the
existing mechanism required to restore the requested behavior. Verify the
persisted result and the affected runtime behavior afterward.

Do not mutate data merely to hide a reproducible application defect. Fix the
application source when the source is wrong.

Authoritative operational contracts:

- `docs/operations/release-and-outage-prevention.md`

## Failure reporting

A caught error is reported or it is not caught.

A `catch` that writes to a console and continues is a failure nobody learns
about. It is refused mechanically by `eslint.config.mjs` and it is refused here.
Every `catch` must throw, return an error status or failed result, or put the
reason into state the caller actually reads.

There is no "best effort", "non-fatal" or "transient provider" exemption. The
infrastructure is not what fails; the code is. Do not add a tolerance, a retry
that gives up quietly, or a comment attributing a failure to a provider without
evidence that the provider was at fault.

Code that handles a failure must name its recorded occurrence: a production
`[CLIENT_ERROR]` or `[NITRO_SERVER_ERROR]`, or an owner report. Without one, it
is not written, and when found it is deleted. No delays before failing, no
"unconfirmed" or "ambiguous" states, no generic sentence in place of the real
failure, no catch that returns a made-up value.

A name ending in `Safe`, or a wrapper whose body is a try/catch around one call,
is a swallow with a reassuring label. Delete it and let the call fail.

Do not default, placeholder or fabricate state that could not be read. Missing
or invalid required state fails visibly — a manufactured value is worse than an
error because it is indistinguishable from a real one.

Trust the provider. Do not add claims, leases, retry ledgers, re-drive jobs,
polls, scheduled re-reads of provider state or "ambiguous outcome" handling
around a configured provider's call: it owns its retries and idempotency, and a
failed call fails visibly. Provider state reaches us through the provider's
webhooks and through its response to an action we take; a state no webhook
reports is listed for the owner, not covered by a poll.

An operation includes every write it needs, in one batch where possible, and
fails as a whole: a row saved while a later write of the same operation failed
is reported as that failure, not as success.

## Evidence

Embed screenshots showing the result directly in every pull request description. After publishing or updating the PR, check the rendered description on GitHub and confirm the images are visible inline.

A claim about data comes from querying the data.

A claim about a surface comes from loading the surface.

A claim about behavior comes from exercising the behavior.

Compilation, linting, typechecking, builds, and unit tests are supporting
evidence, not substitutes for verifying the real runtime boundary.

Exercise the behavior with what the repository already has. Writing something
new to observe it is an addition and is gated — see Complexity.

A test must not create the state it then asserts. A helper named `ensure*`,
`getOrCreate*` or `*OrDefault` in a test is a prompt to check whether it is
manufacturing its own premise — one of them re-provisioned a live tenant on
every run so that the assertion after it would hold.

Assert the outcome, not the status code. Read a write back through a different
path than the one that made it. Assert the exact status rather than "not an
error".

A failing check is a defect to diagnose before anything else. Read the failure,
find its cause, decide whether the application or the check is wrong, say which
in the commit, and fix that cause. Rerunning, loosening the check, or changing
the line that threw without knowing why is hiding the failure. A check that
passes on a rerun had a real cause: find it. Reporting a failure is not fixing
it.

Do not add a test by default. Add one only when it proves a named, current
invariant more directly than the existing build, browser, MCP or database
verification, and fails only when that invariant breaks. Use the narrowest real
boundary: typecheck or lint for structure, a unit test for an isolated
calculation, parser or security decision, local D1 and the Worker for
persistence, and the E2E suite for customer journeys. Do not write tests that
match source text, mock internal modules, restate a constant, or only prove that
removed behavior stays absent.

Do not declare success while the affected path still contains a known failure,
even when that failure predates the current change.

## Authentication and authorization

Better Auth owns identity, sessions, OAuth state, organizations, memberships,
roles, permissions, impersonation, and Teams.

Use the documented Better Auth mechanisms and the repository's shared permission
utilities.

Do not create shadow authentication state, custom membership systems, tenant
bypasses, undocumented support principals, or parallel authorization logic.

Dashboard, MCP, WhatsApp, and other application surfaces must share the same
canonical authorization and domain behavior.


### External accounts and provider credentials

When a configured auth/provider library can own an external identity or
credential lifecycle, it owns that lifecycle.

For OAuth integrations, use Better Auth linked accounts, social providers, or
Generic OAuth before implementing provider OAuth directly. Wherever Better
Auth's documented provider mechanism supports the required flow, Better Auth
owns:

- authorization redirects, callback and state handling;
- provider account identity;
- access and refresh token storage;
- token encryption and expiry;
- granted scope tracking and incremental scopes;
- access-token refresh; and
- account link/unlink lifecycle.

Application code may store only domain state Better Auth cannot represent, such
as which Google Analytics property, Search Console site, Facebook Page, or
Instagram professional account an organization selected.

Before writing OAuth URL construction, authorization-code exchange,
access/refresh-token persistence, token encryption/decryption, scope merging,
token refresh, or provider-account identity state, verify from the installed
Better Auth version's documented API/source that Better Auth does not already
provide the operation. A provider-specific API requirement is not permission to
duplicate the surrounding OAuth lifecycle.

The same rule applies to other configured provider integrations. For example,
Better Auth Stripe owns subscription lifecycle and subscription state where the
plugin provides the operation. Do not read provider-owned state and recreate
its state machine in application code merely because the data is accessible.

Do not preserve custom credential or lifecycle infrastructure merely because it
already exists. If a canonical provider/library mechanism supersedes it, delete
the custom implementation in the same change.

### Test and review accounts

Do not create user accounts, sign-up aliases or reviewer logins. Use the ones
that exist:

- `CANARY_LOGIN_EMAIL` / `CANARY_LOGIN_PASSWORD` in `.env`
  (`paulchrisluke+app-review@gmail.com`): the one demo and reviewer login. It
  owns the demo businesses, is the login given to OpenAI's plugin review, and
  is what production verification signs in with. It has no access to client
  businesses and no admin role; do not add either.
- `APP_REVIEW_EMAIL` / `APP_REVIEW_PASSWORD` in `.env`: the App Store review
  login.

Another account needs an owner instruction that names it. A guest email on a
test booking is not an account.

## Tenant integrity

Tenant boundaries are strict.

Render and mutate the tenant explicitly targeted by the operation.

Do not fabricate tenant content, silently substitute another tenant's data, or
use unrelated placeholder content when required tenant state is missing.

Preserve existing customer data unless the requested operation explicitly
changes it.

After a tenant write, verify the affected persisted state and customer-facing
behavior.

## Pricing copy

Use Stripe's exact pricing terms, phrasing and breakdown wherever they apply. This governs public pages, SEO metadata, LLM-readable content,
customer-facing billing and documentation. Do not replace their wording with
technical jargon or invent a different pricing tone. Add plain wording only for
Blawby's own subscription and fee.

Read the current primary [Stripe pricing](https://stripe.com/pricing) before
changing pricing copy. Preserve the actual amounts, charge basis, currency,
billing interval and conditions. Standard Blawby Payments deducts its
application fee per payment, and Stripe deducts processing fees. Separate fee
billing uses the business's one Stripe subscription. Additional homes and
separately billed fees are metered and billed at the end of each period ([Stripe usage-based billing](https://docs.stripe.com/billing/subscriptions/usage-based)). Public pages and their Markdown, SEO and LLM projections use the
same canonical published pricing content.

## Vertical focus and domain boundaries

The `service` vertical is specifically and canonically **Legal Services** (solo practitioners, attorneys, and law firms running the Blawby template, modeled on North Carolina Legal Services).

Do not invent or abstract generic service models (e.g. spas, salons, cleaners, trades, or open-ended consulting platforms).

- Offerings are **Practice Areas & Consultations**;
- Practitioners and operators are **Attorneys / Legal Team**;
- Counterparties and prospective clients are **Clients**;
- The booking flow is a **Legal Consultation Request** (`CONSULTATION`);
- Physical and remote contact points are **Offices** / **Practice Locations**.

Any agent or LLM working on the `service` vertical or Blawby must use authentic legal practice domain concepts rather than abstracting to generic service entities.

The `agency` vertical is for agencies, studios, consultants and creators: a
website of pages, a blog of articles, case studies and video, and a contact
form. It has no bookings, products or stays by default, and its address
records are not public location pages. It never uses legal concepts, and it is
not a route for adding generic service models to the `service` vertical.

## Dashboard CMS

CMS work starts from `DESIGN.md`: where screens are built, its workspace map, its ownership table and
its rule for admitting a new concern. Read the generated route tree and the
existing editor and domain operation before adding a file, and remove what the
change replaces in the same change.

Blawby owns the screen definition for web, iOS and Android. Compose each
screen in its existing server document, including its title, ordered content,
empty state, available actions, destinations, artwork and presentation.
Web and the native apps render that document with reusable controls. A new
route using existing controls must work without a route-specific SwiftUI
view, Compose function or client table of destinations. When a screen needs a
new control, implement its semantics in the shared contract and its renderers.
Platform adapters handle device capabilities such as requesting notification
permission, opening OS settings and selecting a photo.

Remove the screen composition, routing tables and assets the document
replaces in the same change. Verify the same account, workspace and route
on web, iOS and Android, follow a server-supplied action, and check the
destination and return state. Name the routes actually exercised in review.
An API decoding check establishes compatibility with installed builds.

## Customer documentation

When creating or editing customer help articles, read
`.agents/skills/write-help-docs/SKILL.md`. Relevant workflow sections require
screenshots captured from the running application and published with the article.

## Local development

Follow the Local setup section of `README.md`.

Use the repository's documented setup, fixtures, authentication, and local
runtime paths rather than recreating their individual steps manually.

Run one resource-intensive local check at a time, including builds, typechecks,
browser suites, simulator runs, and benchmarks. Coordinate across agents and
reuse a running service when it serves the same checkout and fixture. Record
the process IDs and ports of local runners you start, stop their entire process
trees and any simulators you boot when the check finishes or work pauses, and
verify that those runners and listeners are gone. Keep benchmark artifacts on
disk.

## Marketing execution

For feature launches, blogs and social distribution, read
`.agents/skills/blawby-publishing/SKILL.md` before publishing. It covers
content selection, article writing, SEO research plans, and authorized distribution.

For Blawby marketing videos, use `.agents/skills/blawby-marketing/SKILL.md`.
Product facts and voice are in `.agents/skills/blawby-marketing/product-profile.md`.

The marketing skill uses the official HyperFrames skills. Install them with
`npx skills add heygen-com/hyperframes --all`; they are not committed.

## Shared dashboard screens

Where and how dashboard screens are built is decided once, in `DESIGN.md`
("Where screens are built", #2296). Read it before adding or changing a
screen.

The server's Today document owns the workspace and personal agenda, including
card ordering, empty states, the website preview on an eligible empty workspace
Today, and the optional first-run notification sheet. Change content,
eligibility, controls and destinations in the document. The Expo workspace at
`apps/dashboard` renders Today, the Inbox and every other server layout
document on web, iOS and Android and owns shared interactions. Hosts supply their existing authenticated transport, navigation
and device APIs.

## Agent notes and pushes

Notes an agent keeps between sessions never override this file. A note about
where to push is not a review of what is pushed. A push straight to staging runs
no E2E suite, so behavior changes go through a pull request.
