# Dashboard CMS design

The dashboard CMS is built from a small set of named patterns. A new screen
picks one of them, and review can say "that is an index, indexes do X". When a
screen cannot be built from these patterns, change this guide and the shared
implementation together.

Airbnb's host tools are the reference. We aim for the same behaviour, not the
same pixels, and where Airbnb has no equivalent we say so.

## Where screens are built

Decided in [#2296](https://github.com/Blawby/blawby/issues/2296). This is the
one place the rule is written; other guidance links here.

- Dashboard screens are built in `apps/dashboard` (`@blawby/dashboard`), the
  shared Expo screens and layout renderer that draw on web, iOS and Android.
- The app is `apps/blawby` (`@blawby/app`): expo-router routes, sign-in, push,
  links and the EAS build and submit configuration, keeping the store
  identities `com.krabiclaw.app` and `com.blawby.app`. It mounts screens from
  `@blawby/dashboard`; it holds no screen of its own. There is one app: do not
  start another Expo app or add routes to `apps/dashboard`.
- Lists, agendas, settings and simple forms are server layout documents: the
  server sends layout, wording and actions, and the one Expo renderer draws them.
  Rich interaction (Calendar, All Homes, editors, photos, checkout) is a
  hand-written Expo screen. Both read every word from the server's language
  catalogs and call the server's operations; a screen writes no wording of its
  own. The operation lives in one domain module shared by its HTTP route, MCP
  tool and document.
- Nuxt and Vue serve public tenant sites, marketing, docs and web authentication.
  Nitro serves the dashboard web build and the application APIs.
- The Swift (`Blawby/blawby-ios-app`) and Kotlin (`Blawby/blawby-android-app`)
  apps are frozen: no new features or screen changes. Only fixes that keep
  released builds working land there. Both are deleted at cutover.
- Brownfield (`expo-brownfield`, dashboard re-pins, AAR releases) is how the
  Expo screens reach the frozen apps until cutover. It is transitional: do not
  extend it or move a new screen onto it.

The shell around every screen (the workspace's tabs, the panes of a URL with
their titles, Back and Close, the Menu and search) is `apps/dashboard/src/shell`,
drawn from the server's workspace description and the documents the panes read.
On the web, Nitro serves the Expo page and its initial documents through
`server/routes/dashboard/[...path].ts`. The app mounts the same shell from
`apps/blawby/app/dashboard/[...path].tsx`.

## Two axes

Chain is how deep content nests. It is unbounded: an index may open another
index, and `Menu > Website > Pages > page > section > field` is fine.

Presentation is how one node renders. There are exactly two renderings, chosen
by viewport width, never by depth.

## Index and leaf

| Term | Meaning | Example |
| --- | --- | --- |
| **Root** | The scope switcher. Not editable content. | Organization, Personal |
| **Index** | Routes onward. Its rows are links, and each previews its current value. | Location, Menu, one dish |
| **Leaf** | Edits one concern and commits. | A dish's price, a post's body |

An index may contain another index. A leaf never links to a deeper editor; if
it needs to, it is an index. Nothing in the dashboard is a third kind.

A level owns something: a task, entity or set of settings the owner names,
orders, deletes or configures as one. A category that only groups links is not
a level. Navigation lists have no inert headings; every row is a destination or
an action.

Before adding a concern, name its data owner, its operation, the editor that
already edits it, its parent, its scope, its permission, and how its write is
read back. Add it beneath that owner or link to the existing editor. A new
Product kind adds rows to the one Product editor. A new theme adds no CMS
route or writer.

## The organization's workspace

`O` is `/dashboard/:orgSlug`. Every theme has the same five tabs, in this
order:

| Tab | URL | Holds |
| --- | --- | --- |
| Today | `O` | the day's agenda |
| Calendar | `O/calendar` | bookings and availability by day |
| Catalog | `O/products` | what the organization offers |
| Messages | `O/messages` | guest and internal member conversations |
| Menu | `O/menu` | a launcher |

The Menu opens the workspace’s reports, catalog actions, team, website, billing,
account and help. The server document supplies their order, available actions,
illustrations and chart geometry for every client. Desktop and mobile browsers
use the same document as the native Menu. Earnings, Insights, and Plan and
billing use workspace permissions. Platform accounts and reports are available
to authorized Better Auth admins inside Blawby’s organization.

| Destination | URL |
| --- | --- |
| Website | `O/website`: Pages, Careers, Blog, Posts, Reviews, Q&A, Brand, Preferences, Inquiry form, Website booking |
| Preferences | `O/website/preferences`: Status, Languages, Domains, Currency |
| Pages | `O/website/pages`, a page `O/website/pages/:pageId` |
| Careers | `O/website/careers`: tenant-scoped job listings with draft, published and closed states; applicants submit through the existing inbox |
| Blog, Posts, Reviews, Q&A, Brand | `O/website/blog`, `/posts`, `/reviews`, `/qa`, `/brand` |
| Newsletter | `O/website/newsletter`: retained contacts, sender email and sending-domain DNS verification; the native Website index opens the same editor |
| Locations | `O/locations`, a location `O/locations/:locationSlug` |
| Team | `O/team` |
| Connections | `O/integrations` |
| Earnings | `O/earnings` |
| Payments | `O/payments`: the organization's Stripe account and payouts |
| Plan and billing | `O/billing`: the plan and its one change, services sold beside it, and Stripe's portal |
| Insights | `O/insights`: performance and reviews |
| Platform accounts | `O/platform-accounts` |
| Shipping and pickup | Catalog's settings cog opens `O/shipping` for physical items or `O/shipping/pickup` for menus with dishes. Catalog stays lit. |

Notification settings live in Account settings at
`/dashboard/account/profile/notifications`, one row per category; they are not
a Messages filter. There is no generic Activity feed. Financial range labels
name the interval they read.

The shell belongs to Better Auth's active organization: the route's, otherwise
the session's. Account settings (`/dashboard/account/profile`) and Past
activity (`/dashboard/account/activity`) are one page each; opened from an
organization they keep its tabs and exit back to it. A lawyer connecting Google
Calendar is still in their firm. Personal (the buyer's Today, Calendar,
Messages and `/dashboard/account/menu`) is reached only by Switch to Personal.
Opening a page never changes the active organization.

### Group conversations

An internal group conversation owns its name and participants. Its details
sheet renames it, adds and removes people, and lets a participant leave,
through the team-conversation operation; the thread's capabilities decide which
actions show. The creator and participating owners and admins manage a group.
This never changes workspace membership. Direct, guest and stay conversations
cannot be edited this way. Removal and leaving end access to the transcript;
history is kept.

### Today and Upcoming

Workspace Today shows what needs the viewer today. Upcoming shows scheduled
work and bookings over the next 30 days. The server reads bookings, tasks and
payments in one D1 batch and authors the layout, labels, images, controls and
actions. The workspace and personal endpoints serve their respective documents
from `/api/dashboard/today?document=true` and
`/api/account/today?document=true`. `server/utils/agenda-layout.ts` composes
both. The shared Expo workspace at `apps/dashboard` renders them on web, iOS
and Android.

The workspace agenda contains bookings the viewer hosts, work they can see or
claim, requests or changes awaiting a decision, failed messages, paid orders
to fulfill, and payments to collect. Owners and admins can see the workspace's
bookings and unassigned work. Staff see work within their role and assignments.
Scheduled bookings and jobs lead the list in time order. Where a job belongs
with a booking, the booking can carry its status, such as “Casey accepted.”
Setup suggestions belong in Opportunities.

The heading counts the work in the list using the business's terms. Each card
shows its time if one applies, a 96px photo or illustration of what was booked, a
headline, context, and its available action, with a message glyph where it opens a
conversation. The server includes payment amounts for owners and
admins. On wide screens the cards form a grid with columns up to 380 px wide.
On phones they form a single column. Booking cards open the guest conversation
when the viewer can read it, or the booking record. A job can open its team
conversation, where its notes and photos are kept. Eligible cards have a
separate action to claim work or mark it as done. The header holds Today and
Upcoming, with Add task and Add stay where the viewer has access. The Add task
form includes a due date and assignment, plus a place when the task is a repair.
A guest message's Create maintenance job opens the same form as a repair at the
guest's place, with the message and its photos going with the job, and returns
to the conversation.

On an empty workspace Today, owners and admins can see a signed website
preview when their workspace is eligible. The preview comes first. A live
site has a single View website action. A private site lets the viewer open
the signed preview and offers a separate Publish website action. When no
preview is available, the workspace shows a task illustration with “Nothing
needs you today” or “Nothing needs you in the coming days.” Personal Today and
Upcoming show the buyer's own bookings and stays. Visit cards open their
conversations. An empty personal agenda shows a calendar illustration and
“No bookings today” or “No upcoming bookings.”

Tasks (`/dashboard/:slug/tasks`) is the same agenda with `view=tasks`: every
task as the card above, under Today, Upcoming, Assigned to me and Closed. A
card opens its task.

The Today document can include a first-run workspace notification sheet. It
opens as a bottom sheet on compact screens and a centered dialog on wider
screens. The server determines workspace and provider eligibility. The host
supplies the current device's permission, registration and dismissal state.
The shared renderer opens the offer on eligible devices until registration
or dismissal. The sheet contains the localized copy, artwork and actions. Turn on
notifications uses the platform's permission prompt and device registration.
Not now dismisses the offer for the account on that device.

### Calendar

Calendar cards read the same agenda and open beneath their day. Previous and next
day controls keep the location and filters. A business with one location can
manage its availability directly; this leaves the agenda on All locations so
online bookings remain visible. With several locations, the day view offers the selector. On desktop, the
agenda sits beside the record; below the pane breakpoint the record is one
screen and Close returns to the same range and filters.

All Homes uses the Expo screen in `apps/dashboard/src/calendar` on web, iOS
and Android. The Calendar scope document supplies the workspace date, allowed
actions and inventory URL. The screen measures the date columns before reading
nights. Moving across dates reads the missing part of the visible range, with
an exclusive end date. Moving down the homes reuses that inventory. The
native apps and the web shell open existing booking and night editors through
the same links. The server checks access again when an editor reads or saves.

Places is an Expo grid for restaurant locations, experiences and
consultations. Selected days open a server form. Places take open or block
through `PUT /api/dashboard/places/{kind}/{id}/dates`, and the form writes each
selected place through it. A day closed by location
hours, or empty in an attorney's hours, says why and links to the hours.

Assigned members' cards show the guest's first name, party size, home,
location and check-in or checkout time. Stay access follows the home's member
or team assignment; lodging has no appointment-assignee filter.

Locations, offerings and homes use the shared Responsibility picker over Better
Auth memberships and Teams: one person, one Team, or explicitly Unassigned.
Booking an individual attorney or host records who was booked; changing
responsibility later never rewrites it.

## Verticals

Blawby serves restaurants (menus, dishes, table reservations), experiences
(classes and dated sessions), lodging (homes, stays, nights, turnovers) and
legal services (`service`). `service` means legal services only: offerings are
Practice Areas & Consultations, practitioners are Attorneys, counterparties are
Clients, and bookings are Legal Consultation Requests.

## Catalog

Catalog is Airbnb's Your listings. It navigates rather than edits: kind pills
(All, Menu, Experiences, Services, Places to stay, each shown only when the
business has one) over one grid of photo cards. A menu belongs to a location,
so the Menu appears as one card per location. Every other offering opens the
one Product editor at `O/products/:productId`. Catalog has no location filter.
A lodging business's Catalog is titled Your listings under every pill. Add,
Search and the settings cog are the header's round actions; where a business
adds homes and other offerings, the one Add asks which. Search opens its box
at `?search=1`, and closing it clears what was typed.

Cards show real sections, price and locations, or No photo and No price set.
Online comes from the booking configuration; no location assignment does not
mean every location. Inactive and unpublished items keep their names and state.

| View | URL | First screen |
| --- | --- | --- |
| Catalog | `O/products?kind=` | one card per location's menu, then every other offering |
| Edit menu | `O/products/menu?location_id=` | that location's sections in guest order |
| A section | `O/products/menu/:collectionId?location_id=` | its items in order |

With one location the Menu opens on it. With several, a location must be chosen
before sections can be reordered or added; with none chosen, every location's
sections show side by side. Shared sections are their own list, edited with no
location chosen. Membership and order are always edited against the whole
organization catalog, so a location filter never turns a full replacement into
a replacement of the visible subset.

In the menu workflow a collection is a section: Add section, Edit menu (section
order), Edit section (item order). Remove from section, stop offering at a
location and delete the item are three different actions. Deleting a section
never deletes its items.

A service's overview leads with Assigned team member (who guests book with;
changing it never reassigns existing appointments), Consultation pricing,
Bookings, Description, Page content, Locations and Listing status. Authored
optional facts show; missing ones are offered through Add detail, not empty
cards. A practice area with no booking configuration shows no consultation
concerns.

An offering at locations is priced at each location; an offering at none has
one price. Editing names the selected location and never picks another.
Website visibility is independent of consultation availability.

Discrete list views use one row of round pills under
the title, the chosen one solid, 32px from title and rows. A list carries no
explanatory sentence under its title.

## Tabs, parents and exits

Three separate questions:

- Ancestry (the panes beside a level, and its Back) is the URL: every prefix
  of it that is a screen is a level (`resolveDashboardLevels` in
  `shared/dashboard-route.ts`, over the tables in `shared/dashboard-screens.ts`).
- The lit tab is declared by each destination root as its `tab`. The shell
  reads the root level's `tab` only. A screen that declares none lights none.
- A root's exit is its `back`, on standalone destination roots only. `menu`
  exits to the shell's Menu; a named route is a specific exit (Payments exits
  to Earnings). The five tabs have no exit, and nested levels never declare one.
  Insights is one level at all its addresses: its pages exit to it, and it exits to the Menu.

A booking opened from Today lights Today; the same booking under a calendar day
lights Calendar. In the apps a booking or other record with no list above it in
its address lights the tab of the screen it was opened over.

Back and Close, on the web and in the apps, return to the screen they name as
it was left, with its scroll and search, when it is in the reader's history;
otherwise that screen takes this one's place. Close on a record with no list
above it returns to the screen it was opened over. A form's step goes back to
the step before it, from its arrow and from the device's own Back.

## Who owns what

| Owner | Holds |
| --- | --- |
| Product, its variants and prices | kind, pricing, booking, publication, locations, collections, its page |
| A page, article or post | its own content |
| Location | its place, hours and media; its tables are a `table` Product |
| Organization member | their public profile and their availability in that organization |
| Organization | brand, domains, languages, connections |
| User | account name, avatar, preferences and security |
| Guest messaging | quick replies, scheduled or not, at `O/messages/settings/quick-replies`; the outbox at `O/messages/scheduled` |

Themes own nothing. A theme renders what these hold and adds no route, editor,
writer or authorization.

Quick replies use the message-template operations. One list holds them all, and
one editor edits a reply in two steps: Edit template holds its name and text,
Review template holds what it is for, its booking channels and when it is sent,
each with Edit. From the pane width the list is a column beside what to do with
it, and an open reply takes the frame with both steps side by side and one Save.
It serves every
vertical; managers create, change and delete them. Every confirmed stay also gets its home's check-in instructions from the
server, with no template. The outbox holds automatic delivery snapshots for
managers and each member's own Send later replies; managers can cancel pending
ones. In a conversation, + adds photos or Send later, and ⋯ holds Messaging
settings (Manage quick replies, Suggested replies, Past conversations, the outbox and
Blocked guests). A suggested reply is the
composer's placeholder until Use or Tab fills the field.

### One record, many entrances

An entrance is a link, not a parent. None forks the record's route, draft,
writer or data source.

| From | To |
| --- | --- |
| A location | the same lists scoped with `?location_id=` |
| A menu section | the Product at `O/products/:productId` |
| A Product | its page in Pages, its locations, member availability, Calendar |
| A page a Product owns | that Product, from the page editor's Offering row |
| Search, MCP `admin_edit_url`, notifications, the agenda | the record's editor, built only by `server/utils/dashboard-links.ts` |

`location_id` is a scope and `locale` an identity. Both live in the URL, are
validated before anything loads or writes, survive reload, and are never
guessed. A scope never becomes a global write.

### Products and their pages

A Product may own one page, bound by the page root's `product_id`. Every page
is edited in Pages; the Product's Page content row opens it there and the page
editor's Offering row leads back. A service with no page shows No page and
Create page; nothing infers a binding from a path or title.

Creating a service creates the Product, its default variant, its page at a free
`/services/<slug>` and the binding in one batch under an idempotency key. It
starts unpublished, with no price or booking. A bound page is public exactly
while its Product is published.

Page presentation (hero captures, image focus, story layouts, feature columns)
belongs to the blocks declared in `utils/tenant-page-blocks.ts`; the Pages
section screen draws the fields the registry declares for the page
(`server/utils/block-fields.ts`). On Blawby's products heroes, Pages stores
product images in the ordered `gallery` slot and the background in `media`.
The hero shows the first usable gallery picture; the page carries no other
source for it.

### Places to stay

A place to stay is a Product of kind `stay`. `stay.internal_name` is the
operator-only name used across the dashboard; Product `name` is the public
listing title used for translations and Airbnb. Each has its own leaf.

Stay settings own the home's one location (chosen at creation), check-in and
checkout times, capacity, minimum nights and its team. The price row is the
base nightly price. Property type, rooms, amenities from
`shared/stay-listing.ts` and cancellation policies are public and appear in its
`Accommodation` data. The arrival guide (check-in method, wifi, directions,
house manual, checkout) is private to managers and assigned members. Web, iPhone
and MCP edit the same facts. Beside it, the turnover checklist is one leaf: the
items a clean must leave, in order, each confirmed or counted (a count may follow
the guests arriving that day) and some with a photo and a reference photo. Done on
that home's turnover asks for it, and only owners and admins close past it.

A stay opens at `bookings/:bookingId`, beside its conversation at
`messages/:conversationId/reservation/:bookingId`, and from the Calendar at
`calendar/reservation/:bookingId`, so the tab that opened it stays lit and Back
returns there. A host-created stay records offline
payments and is not blocked by closed nights or minimum stays. A channel stay
is read-only. A published place to stay takes enquiries without online
payments. With online payments, each home can use Instant Book or have its
host approve all reservations. Instant Book holds the nights during checkout.
A request holds the nights while the host reviews it, and the guest pays
after approval. The home can take requests for longer stays, inside its
advance notice, or beyond its availability window. A lapsed hold or request
releases the nights. Today opens the manual-stay form at `O/bookings/stay/new` and
the Calendar at `O/calendar/stays/new`; a saved stay opens under the same tab.

### Organizations

The tenant is Better Auth's organization and the dashboard calls it that.
Choosing, creating and deleting live in Account settings → Organizations.
Deleting is owner-only, checked by `organization.hasPermission` and done by
`organization.delete`.

## Leaf size

A leaf edits one concern. Control count does not decide depth: amenities need
a long searchable list, and that is still one decision.

| Screen | The whole detail pane |
| --- | --- |
| Title | one unframed input and a `44/50 available` counter |
| Listing description | one unframed textarea and a `9982/10000 available` counter |
| Amenities | a searchable selection list with filters |
| Pricing | one value row, one toggle, one link |
| Hours by day | an index of weekdays; the day leaf is one switch and two time pickers |
| Repeating start times | an index of weekly rules; the day leaf edits that weekday's times |

Independent concerns get their own rows. Airbnb's Description is five rows,
each previewing its value and opening its own leaf. Split a form when its
decisions can be edited independently, not to meet a count.

## Controls

The shared dashboard presentation and shell carry sizes, radii and widths.

**Headers.** The shell renders Back, the title and the document’s actions (Edit,
Add, Manage). A tab root opens on a large title with actions on the same row.
A pushed level centres a 16px semibold title between the round Back button and
its actions. Every sheet has ✕ at its top left and a small centred title: a leaf
through the shell, a `DocumentSheet` through `SheetHeader`. Secondary text under
a title is one line.
A sheet over the screen it was opened from has ✕, and a step inside it Back
instead, on a row over its large title.

**The control follows the decision.** A setting is a switch (`SettingRow`); a
reported fact keeps unanswered separate from No. A one-of-N choice is
a set of radio cards. Checkboxes select several items or records in
Select mode. Filters narrow what is visible; selection changes membership.

**Borders mark choices and destinations.** Rows are separated by a 1px hairline
with 24px padding. A bordered card is a choice or a value that opens a leaf,
never a container for a control.

**Let the label do the work.** Omit instructions that repeat the heading,
field, or button. Keep a single short explanation when it changes a decision,
such as who can see a note, what a charge covers, or why a date is blocked.
Keep accessible names on controls. Text Airbnb counts (titles,
descriptions and photo descriptions) shows its counter above the field in
`text-sm` from the start. Other text is counted only in the last tenth of its
limit, above Save beside the sharing note, so the count never moves the text.
Text past the limit is kept, its count says by how much, and Save waits until
it fits. `hint` is
only for `Optional`.

**The index shows saved facts; the leaf owns the draft.** Saved-summary rows
show the real image, price, membership and state. A
draft never relabels the index or preview before it is saved and read back.
Cancel discards the draft. A failed save keeps the submitted values and their
base version, shows the failure and re-reads the record without rebasing. A
write whose read-back failed is a failure. Save is enabled for a valid pending
change, including a retry. Required errors show after interaction or submit.
Immediate actions and read-only settings have no commit footer.

**Team.** The header carries Invite. Members and Pending invitations are compact
hairline rows: avatar, name, "(you)" and email on the left, the role once on
the right. Remove member asks for confirmation; Resend and Revoke sit in a
pending row's overflow. New invitations start as Member. Web and iOS read the
same Team response for labels and available controls.

**Icons.** Icons mark destinations and meaningful choices; a title, URL or
price gets none. A row's `icon` is drawn as a bare 24px
outline; a real picture or provider logo (`lead`) replaces it, never both.
Single choices with pictures use radio cards with a 32px icon. Icons come from the registry that owns the concept, never
inferred from a label or URL. Use Lucide first; custom drawings go in the
`krabi` collection in `build/icon-data/custom-icons.json` (24×24, 2px rounded
strokes, `currentColor`). Icons are hidden from assistive technology, and
selection never relies on colour alone.

**Gutter.** The panel gutter (16px, 24px from `sm`) is the one
horizontal edge for Back, title, rows, fields and Cancel. Components inside a
panel add no padding, scroll container or column. A row whose highlight reaches
the edge pulls into the gutter (`-mx-4`). Commit footers are framed by the
panel.

**Cards.** Every card is the one card (see "One card" below). An empty state
is the document's own.
Dashboard-wide status (the live connection, a failed background refresh) is the
shell's one banner; a screen shows only its own failures.

**Widths.** Below `lg` a level is the whole screen or a drawer. A level alone
in the frame is one of three things:

- Scaling content (grid, table, calendar, chart) takes the frame: Today,
  Calendar, Catalog, Insights, Media, Transactions.
- A settings index pairs with its first row via `autoOpen`: Account settings,
  Connections, Plan and billing, Earnings.
- A list with nothing to open (Notifications, Past activity, Paid, Platform
  accounts) or a single-concern screen (Menu, a calendar day) is a column:
  its level's `column` set to `reading`, `leaf` or `record`.

Widths live in the shell's panes (`apps/dashboard/src/shell/Panes.tsx`); a
screen never states one.

**Text fields.** Names, dates and addresses may keep outlined fields. Prose
uses an unframed text area that grows with its content.

**Preview.** Product, Page, Post, Article and Links previews use the
shared `preview` document field, rendered by the Expo `PreviewScreen` (an iframe
on web, `react-native-webview` natively). An eye control opens the real tenant page with its preview token; the URL holds mode and device, and
closing restores the same concern. Preview never renders the draft and never
publishes. Share uses only a real published URL. Prices, assignments, hours and
settings get no preview. A dish preview needs an explicit location where the
dish is offered, never the first candidate. The preview token needs
organization-wide content access.

**Languages.** Languages is an index with no page-wide Save; Add language is
separate from Publish, Disable and Delete. Translations are a mode on the
owning record. Saving a translation does not publish the language, and the
writer preserves fields the editor does not show.

**Public addresses are assigned.** Only an Article has a row that edits its
slug, in its settings and its publish check. Renaming a Product,
Page, Article, Post or Location keeps its address. New translations get their
source's address in the new language.

**No status badges.** The status of a reservation, a task or an appointment is
a line of plain text under its heading, and the status of a list row is plain
text in its context lines, never a badge. Only a card's picture carries a pill,
such as a listing's Listed.

**Sizes come from the theme.** Controls are `lg` (16px text, 44px tall, 8px
radius); the commit bar's Save is `xl` (48px). Sub-labels and counters are 14px
`text-muted`. Focus is a 2px `text-highlighted` ring. Buttons are neutral: navy
in light, white in dark. Coral marks status and selection only (the lit tab,
today's date, unread dots). Switches are black.

**One card.** A card takes the platform theme from
`shared/dashboard-presentation.ts` (white on white in light, navy on navy in
dark), 16px radius, no border, a soft shadow, and none of the shadow inside
another card. A screen never writes its own rounded, bordered,
filled box. Charts draw in the accent: Earnings stacks each source as a step of
coral, and a legend is a dot of the same colour on the row it names.

## Canvas and composition

A canvas edits the artifact directly: the writer types into what readers will
see. It is exempt from leaf size and nothing else. It renders inside the shell
as an index level that takes the frame (`frame`), and re-roots like
any level. It has no Cancel/Save footer; its title is in the canvas, and Save,
Preview and metadata stay in its header.

An article's page is only its writing: its title and its blocks, drawn as they
read. The document's `editor_bar` replaces the header with one bar: Back, +,
Save draft, the settings and Publish, with undo, redo, the title and the preview
from `lg`. + opens Add a block, every kind by name under Text and Media, and "/"
on an empty line offers the same at the caret. The chosen block is outlined; its
tools are a bar under the header below `lg` and a row of their own over the block
from `lg`, so they never cover the writing.

What describes the article (cover, status, visibility, address, author,
collection, category, excerpt, search keywords, languages, deletion) is one
`values` row each on its settings leaf: a sheet on a phone, the second pane from
`lg`. Publish opens "Ready to publish?", the rows a reader finds the article by,
and `save_blocked` says what is missing. A new article asks for nothing before
the writing. The canvas is `apps/dashboard/src/catalog/ArticleCanvas.tsx`, the
bar and the tools `apps/dashboard/src/EditorBar.tsx`, and the block operations
`shared/article-blocks.ts`. The test: editing the artifact is canvas; describing
it is a field.

A short Post is composed in one place: media first, then caption and
destinations, with the preview beside it on desktop. Headline, link button and
location sit in More options. Save draft is secondary to Publish. Each
destination keeps its own receipt; website publication never implies social
delivery. The composer and MCP use the same writer and publisher.

## Presentation

| Width | Chrome | Detail |
| --- | --- | --- |
| `< md` (768) | Bottom nav | Modal leaf drawer over its parent, commit bar at the base |
| `md` to `< lg` | Top nav | The same drawer |
| `≥ lg` (1024) | Top nav | Pane beside the index |

One shell owns both renderings; there is no separate mobile screen.
Below `lg`, a leaf is a sheet over
its index, with a backdrop and modal focus. The sheet is the only motion.

The two columns show the deepest two levels. Opening a child re-roots: the
index column becomes the screen you were on. Back moves up one level.

### A level is a table entry

A URL segment is a level, and a level is one entry of the screen tables in
`shared/dashboard-screens.ts`: its path, the document it reads, and whether it
is an index.

| Kind | What it is | Controls |
| --- | --- | --- |
| **index** | lists rows linking to its children | Back → parent |
| **leaf** | edits one concern; no children | Close → parent · Save |
| **sheet** | a short flow over the screen that opened it | Close → that screen · one step |

To add a screen, add its entry under its parent's path. The web and the apps
reach it at once: neither has a route table of its own.

`resolveDashboardLevels()` is the one source of a URL's levels, their order and
their Back. The shell derives each level's mode from how much is open below it.

| Mode | When | Renders |
| --- | --- | --- |
| `index` | nothing below is open | its content, full frame |
| `pair` | one child is open | the desktop index column; below `lg`, the sheet's backdrop, or hidden for a child index |
| `yield` | something deeper is open | nothing: the levels beneath it own the frame |

Only the shell reads `mode`. Screens carry no breakpoints of their own.

### A sheet over the screen it was opened from

A table entry's `sheet` makes its level a sheet at every width: the whole of a
phone, and centred over the page from the pane width. `?from=` names the screen
under it by its path in the workspace (`menu`, or `today` for Today). Every step
of the flow carries `from`, the way through Stripe included, and closing returns
to that screen. `always` is a sheet without `from` too, over the level above it;
`opened` is an ordinary leaf without one.

### Offers

`shared/offers.ts` describes the three offers (Blawby Payments, managed ads and
the strategy service), the kinds of business each applies to and the order they
are made in. The Menu shows the first one the business does not have as one
tappable card; payments stays there until Stripe has enabled charges. The card
opens the offer's introduction: `artwork` with `artwork_style: 'panel'`, the name
and one sentence, benefit rows ending in the price, and `pinned_action`, the next
step the business actually needs. Any screen that offers one of these opens the
same introduction with its own `from`, an address under the dashboard with its
query, which closing returns to. An introduction for payments is at
`/dashboard/:organization/billing/payments?from=…`. Stripe setup needs a plan
that includes payments: How you get paid leads to the introduction, and that to
the upgrade, until the plan has them. `paymentsSetup` and `hasPayments` in
`shared/offers.ts` decide that everywhere: an agency is not offered payments, so
it has no Payments row, screens or setup unless it already has a Stripe account.
A business that lists homes reads the
per-home charge beside the Business price.

### Pairing and auto-selection

On desktop every non-root level renders beside its parent. Destination roots
stand alone. Within a destination, levels pair with their parent:
`Website | Pages`.

| The index's children | `autoOpen` | Examples |
| --- | --- | --- |
| fixed leaves or settings sections | its first child | page editor, product, Brand, Website, Connections, Account settings |
| arbitrary records | none | Catalog, Pages, Blog, Posts, Locations, menu sections, Team |

`autoOpen` navigates with `replace`, fires only on arrival at the bare index,
and does nothing below the pane width.

### What the URL holds

A URL names a record, concern, keyed item, tab or mode, and a reload rebuilds
it. Temporary state (a picker, popover, confirmation) is not in it.

- Keyed items use ids: `price/amounts/:variantId`, `sections/:blockId`.
- Views keep their query: `?collection=`, `?tab=`, `?kind=`.
- The server reads the first paint's documents in the request for the page and
  sends them in its HTML (`server/routes/dashboard/[...path].ts`); the
  browser draws from them without a request. No skeleton for first paint.
- An empty destination waiting on a client read shows a small indicator in a
  clear region, with its label available to assistive technology. List and grid editors share it; loading never fabricates records
  or adds card borders. Existing records stay visible during refresh. Saving,
  uploads and image loading keep feedback local to the operation.
- A mode is a query on its record's URL: translations are
  `?editMode=translations&locale=<locale>`, opened by the catalog screen's
  Translations control and saved through `/api/dashboard/localization`.

### Closing and Back

Beside its index a leaf draws only Save; Close and Cancel belong to the drawer
below `lg`. Close, Cancel, backdrop, Escape and swipe discard unsaved edits and
return to the parent: `router.back()` if the user came from there, otherwise
navigation to the parent with `{ replace: true }`.

The screen tables are the only parent graph. When the same levels need a
second parent they are listed under it again: `bookingScreens()` puts a booking
under calendar days, Today and a conversation, and a form's Questions are under
the website's inquiry form and a home. Nothing else is listed twice.

## Creating

Creation presents the whole task. `Add` opens `new` in the record's own slot. A
Post opens its composer, an Article its canvas, and a dish asks for photo,
name, description and amount on one screen. A practice area is named on a step
of its own, then its photo, description and price follow; the form keeps both
steps and Create saves them once. Context supplied by the entrance
(kind, section, location) is not asked again. Practice areas need no photos.
An empty lodging Catalog offers manual creation and Airbnb import side by side.

Optional facts do not block a draft; publishing names what is missing. A task
that truly needs steps is a form in steps. Opening never persists an empty
record: the editor keeps the draft with its idempotency key until Save draft,
Create or Publish. A retry after failure creates nothing new and keeps the
author's input.

## Committing

Cancel on the left as a text button, Save on the right as the only filled
control, pinned to the base of the pane or drawer. Save is disabled until there
is something to save.

### Data loading and single-batch rule

A CMS screen, index, or editor must resolve its complete initial view in
**one D1 batch round trip** on first load (`executeBatch` with membership and
prepared resource queries in `server/utils/dashboard-context.ts` or
`server/utils/dashboard-editor-resources.ts`).

Never introduce sequential API waterfalls or per-field endpoints:
- An index or leaf reads its data in the initial document or one batched loader.
- User interactions handle just-in-time prefetching.
- Mutations commit in one batch write and broadcast changes over the
  dashboard's realtime connection (`apps/blawby/src/web/realtime.ts`).

## Ordering and membership

Reorder is a mode. Rearranging stays local and commits one complete order when
the mode closes; order endpoints reject a partial order.

Move is separate from Reorder: it transfers membership from an explicit source
to an explicit destination. It is one operation
carrying both sections' expected orders and appends moved items in source
order. A stale snapshot changes nothing and offers Use current items. Moving a
dish between sections does not change where it is offered or whether it is
published.

## Domain rules in the editor

A control must not be able to build an invalid state. A price belongs to a
variant, so the editor asks for a price per variant.

Classes, consultations and reservations share the one 24-hour cancellation
rule in `shared/availability-settings.ts`; stays keep their own policies.

Experience availability lives in Calendar, using saved sessions. Add
availability opens the occurrence editor; Repeating times opens the location's
weekly rules, which have no end date. Physical start times need an explicit
active location and its timezone. Online sessions use the host's working hours;
`online` is a booking scope, never a Location.

## Records

Booking and stay summaries follow Airbnb's host web detail. The record shell
has a 64px header with a centred 16px status title and ✕ on the right; the
record column is at most 504px wide and centred.

A record leads with a 320px square of the resource's own photo, guest avatars
overlapping its lower edge. An absent photo stays absent; organization artwork
never stands in. A group's primary avatar is 84px on mobile and 112px on
desktop, beside a raised circle with the remaining guest count; a single guest
is 108/144px. Use the Better Auth portrait, otherwise the first initial; never
invent portraits. The title, 28px on mobile and 32px on
desktop, is the first name, or "Ana's group of 2", then
dates, nights and the resource name. Under the name, a stay
says where it stands ("Currently hosting · 2 days left").

Arrival facts come first, then private team notes (the ledger composer inline),
guests and cancellation, total, payment and booking metadata. A stay's request
text is Guest requests, which guests can read. Missing facts never become
invented rows.

Message and Call appear with the party and dates in the reservation header
when the viewer has access to contact the guest.

List rows without an image show a muted icon in the same footprint.

## Errors and empty states

A route or record that does not exist for this organization returns 404 at the
level that cannot render it.

A missing record 404s; a failed request is a state the screen shows, because
the record may still exist. `isNotFoundError` in `utils/errors.ts` tells them
apart. Never show a blank editor whose Save would write unchanged data back.

A section with no items or a location with no sections shows its own empty
state.

## Building to Airbnb parity

Read the Airbnb page before drawing anything: open the real screen in the
owner's logged-in browser and mirror its sections, headings, rows, labels and
card shapes. Earnings is the Performance month card, Payments to collect, one
Payouts row and Reports; Stripe's dashboard lists the payouts. Payouts is How
you get paid, Add payout method and Need help?. When Airbnb has no equivalent,
say so in a comment and build the smallest honest screen.

One screen per concept. Today, the Inbox, messaging settings and automatic
messages are server layout documents drawn by the one Expo renderer, across
workspace and personal documents. A buyer's and a tenant's booking are the
same screen, read from the document of the scope it is opened in.

Personal Payments (`/dashboard/account/profile/payments`) opens payment and
refund history directly. A member's profile saves separately from their
availability; unknown Hours say Not set.

Use customer words: "Paid", "Refunded", "On its way", "Get receipt", "Send a
refund", "Who's coming". Never "captured", "fulfillment", a Stripe id or a UTC
qualifier. Money words come from `paymentStateLabel`. Provider status is
re-read on load, not behind a button. Pictures come from real data, never a
placeholder face.

## Where we differ from Airbnb

- Plan and billing: what the organization pays Blawby. Owners change it,
  admins read it, members do not see it.
- Platform accounts: every account and impersonation, for Better Auth admins
  only, enforced by Better Auth's admin plugin.
- One editor for every Product kind.
- Blog articles on a canvas, and short Posts to the website and social
  accounts.

## Naming

Use the owner's words, not the schema's: Catalog; Menu, Experiences, Places to
stay, Practice areas & consultations; a menu's sections and items. A variant is
a purchasable version of one offering, never a section. Collection never
appears in the menu workflow. `ProductPresentation` names item kinds and their
plurals for public pages.

## Connections

Every connection opens a settings leaf, drawn like Airbnb's settings
pages: no card outline, section headings at 18px semibold, rows parted by one
hairline, a picture on every row, and Disconnect as an underlined text link.
The panel's save bar is the only other line. What a host reads (name, purpose,
the three "What you get" lines, what the provider asks to approve, the item
noun) comes from `shared/integrations.ts`. The server supplies the document at
`O/integrations/:provider`.

Not connected shows What you get, one button and the approval line. Signed
in, it asks "Which Page is this business?" from the provider's list; connected,
the same list shows what is in use, and can change it where the server takes a
new choice. A row that cannot be chosen says why. Pictures are the provider's
own (a Page's picture, a server icon, a home's photo) or initials, never a
generic glyph; the same holds for every workspace row and the switcher.

## Moving from Hostaway

The move lives at `O/integrations/hostaway-migration`, reached from
Connections. The host pauses the affected Airbnb listings, uploads a Hostaway
reservation CSV, matches its columns and homes, and adds manually blocked
dates. The guide shows the planned imports before the host saves them and
checks the connected calendars before the host reopens the listings. During
home matching, the host can also supply an account ID and API secret from
Hostaway’s Settings → Hostaway API. Blawby uses those credentials to read
rules and dates through [Hostaway’s public API](https://api.hostaway.com/documentation)
for the matching listings. The credentials stay in the open form. A stay
that needs attention appears in the review so the host can resolve it before
importing.

Moving again writes only what a home does not already hold, so a stay the host
has since edited keeps the edit. The move invents no payment, sends no
confirmation and collects nothing. Checking reads Airbnb itself for every moved
stay and blocked night.

A Products block can use the Recently viewed source instead of selected products
or a collection. The page owns its placement and heading, edited through the
existing block settings and content-block operation. It shows the visitor's
available cart items first, then recently viewed offerings, only after consent.
Home pages place it below the hero unless their authored content places one;
product pages include it at the bottom
unless their authored content already places one. Product records, prices,
publication and inventory remain the sources of the cards.
