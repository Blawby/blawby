# Dashboard CMS Control Matrix & Visual Parity Audit

> **Status:** Reference specification for [#2296](https://github.com/Blawby/blawby/issues/2296) (tracked in [#2407](https://github.com/Blawby/blawby/issues/2407)).  
> **Golden Vue baseline:** `2be970b3ebe` (2026-12-04 — last commit before the `#2352`–`#2365` migration PRs; **457 Vue files**: 296 pages, 103 `components/dashboard`, 57 `lib/components/workspace`, `layouts/dashboard.vue`).  
> **Current Expo baseline:** `staging` @ `4f18362e6` (**75 files** in `apps/dashboard/src`).  
> **Visual comparison fixture:** Identical local D1 snapshot of `cove-cabins` (`local:seed --lodging`) rendered on both commits at desktop (`1440×900`) and mobile (`390×844`).

---

## 1. Executive Summary

At `2be970b3ebe`, 294 of 296 dashboard pages were built in Vue on top of a compact set of **24 reusable UI and interaction patterns** (`DashboardIndexPanel`, `DashboardLeafPanel`, `EditorNavigationList`, `DashboardListEditor`, `DashboardGridEditor`, `StayPhotoGrid`, `StayNightCalendar`, `BookingDetails`, `EarningsBars`, etc.). Only 2 pages (`Today` workspace and `Today` personal) mounted Expo.

Between `#2352` and `#2365`, screens migrated into `apps/dashboard/src` split into **three incompatible regimes**:

1. **Layout Document Renderer (`Screen.tsx` + `Layout.tsx`)** — 12 primitives (`row`, `column`, `grid`, `text`, `image`, `icon`, `divider`, `spacer`, `menu`, `preview`, `search`, `toggle`), used only by Today, Inbox, Automatic Messages, and Scheduled Messages.
2. **Monolithic `CatalogScreen.tsx` + `CatalogForm.tsx`** — ~30 optional sub-blocks stacked in one vertical `ScrollView`, where rich Airbnb-style screens (Listing Editor, Photo Tour, Booking Detail, Website Editor, Earnings, Integrations, Account) were flattened into uniform text rows (`Rows.tsx`) and generic inputs (`CatalogForm.tsx`).
3. **7 Route-Specific One-Off Expo Screens** — `AllHomesScreen.tsx`, `PlacesScreen.tsx`, `InsightsScreen.tsx`, `SearchScreen.tsx`, `PreviewScreen.tsx`, `AgreementPrepareScreen.tsx`, and `AgreementSignScreen.tsx`.

### Three Cross-Cutting Regressions Behind Most Visual Drift

| Systemic defect | Affected screens | Root cause in `4f18362e6` |
| --- | --- | --- |
| **1. Invisible card surfaces & missing illustrations** | Menu, Listing Editor, Earnings, Insights, Catalog Grid | `Cards.tsx` and `Rows.tsx` render `backgroundColor: ink.card` (`#FFFFFF`) over `#FFFFFF` background with no border or shadow (`EditorNavigationList.vue` used `shadow-[0_8px_24px_rgb(0_0_0/0.08)]` + `border-2`). Menu banner illustrations and row icons are also missing on web. |
| **2. Broken desktop shell chrome & lost master/detail split panes** | Listing Editor, Website Pages, Earnings, Catalog, Integrations | `DashboardShell.vue` + `DashboardIndexPanel.vue` (`paired-size="39"`) kept persistent top tabs and paired index/leaf panes. Several `CatalogScreen` routes hide top tabs, collide the back arrow over the top-left Blawby mark, and constrain grids into narrow left columns. |
| **3. Rich domain controls flattened into generic rows/radios** | Listing Editor, Photo Tour / All Photos, Single-Home Calendar, Booking Detail, Earnings, Insights, Amenities, Blog | Complex Vue controls were reduced to plain `RowGroups` text lists, integer `radio` lists for photo reordering (`server/utils/photo-screen.ts`), Unicode `☑`/`☐` checkboxes (`CatalogForm.tsx`), and static text summaries without charts or inspectors. |

---

## 2. Canonical Control Matrix (24 Shared Controls)

Every dashboard screen — including Today, Calendar, Listing Editor, and Booking Detail — should be a **server document that places controls from this bounded matrix**, with each control implemented once in `apps/dashboard` to the visual and interaction fidelity of the tuned Vue original.

**Status legend:**
- **One-Off Screen** — Built as a route-specific Expo screen rather than a document-placed control.
- **Partial / Stripped** — Control exists in `apps/dashboard/src/catalog/*`, but missing key visual or interaction fidelity.
- **Flattened** — Replaced by generic `RowGroups` / `CatalogForm` text rows or radio lists.
- **Missing** — Not implemented in `apps/dashboard`.

### A. Shell, Chrome & Navigation (4 controls)

| # | Control | Vue reference (`2be970b3ebe`) | Screens placing it | Current Expo status (`4f18362e6`) | Fidelity requirements |
| --- | --- | --- | --- | --- | --- |
| 1 | **Workspace Shell & Split Panes** | `DashboardShell.vue` (490L), `DashboardIndexPanel.vue` (201L, 95 uses), `DashboardLeafPanel.vue` (153L, 133 uses), `DashboardTopNav.vue`, `DashboardMenuSlideover.vue`, `DashboardNavbarLeading.vue` | Every workspace & account route (296 pages) | **Partial / Stripped** (`WorkspaceTabs.tsx`; in-flight refactor on `claude/web-host-shell`) | Persistent desktop top nav (`Today`, `Calendar`, `Catalog`, `Messages` with unread dot, user avatar + menu drawer) and mobile 5-tab bottom bar. Two-axis presentation: single-column on mobile, resizable/paired master-detail panes (`paired-size="39"` or 50/50) on desktop with active row accent bar (`inset 3px` or dark card ring), sticky `DashboardPanelFooter` (Cancel/Save), impersonation banner, and status banner. |
| 2 | **Segmented Pill Switcher & Filter Pills** | `UTabs` pill variant (`ProductEditorPage.vue` L89–100), `DashboardFilterPills.vue` (6 uses), `DashboardLocationFilter.vue`, `DateRangeFilterPill.vue` | Listing Editor (`Your space` / `Arrival guide`), Catalog, Blog, Categories, Media, Insights | **Partial / Stripped** (`Chrome.tsx` `Filters`) | Rounded-full muted track with sliding elevated white active pill (Listing Editor full-width 2-up tabs), horizontal wrap filter pills with active inverted fill, and underline range tabs (`Last 7 days` / `Last 30 days` / `Last 365 days`) on Insights. |
| 3 | **Command / Search Palette & Inline Search** | `DashboardSearchPalette.vue` (167L), `BookingSearch.tsx` | Global search (`Cmd/Ctrl+K`), Calendar booking search, Catalog search | **One-Off Screen** (`SearchScreen.tsx`, `BookingSearch.tsx`) | Instant debounced search across listings, bookings, guests, and pages with keyboard navigation, pagination (`Load more`), and deep-link anchor return. |
| 4 | **Empty State & Floating Action Footer** | `DashboardEmptyState.vue` (60 uses), `DashboardPanelFooter.vue` (7 uses), floating `View` pill (`ProductEditorPage.vue` L161–165) | All lists, indexes, and leaf editors | **Partial / Stripped** (`Chrome.tsx` `EmptyState`) | Centered 112px custom illustration + title + guidance + primary CTA inside clean surface; sticky bottom save/cancel footer when dirty; centered floating dark pill CTA (`View`) for previewable editors. |

### B. Index, Card, List & Grid Editors (6 controls)

| # | Control | Vue reference (`2be970b3ebe`) | Screens placing it | Current Expo status (`4f18362e6`) | Fidelity requirements |
| --- | --- | --- | --- | --- | --- |
| 5 | **Navigation Index & Editor Cards** | `EditorNavigationList.vue` (217L, 53 uses), `ProductEditorPage.vue` (2,418L), `SettingRow.vue` (18 uses), `DashboardSurface.vue` (26 uses) | Listing Editor (`cards` variant), Website, Settings, Account, Team, Integrations, Billing (`rows` variant) | **Flattened** (`Rows.tsx` 80L) | Two explicit variants: **`rows`** (80px min-height, leading 48px rounded thumbnail/avatar/icon, status dot, chevron, `inset 3px` active bar) and **`cards`** (Airbnb-style elevated `rounded-xl` cards with soft drop shadow, `border-2` active ring, and typed rich summary slots: **fanned 3-photo collage + photo count pill**, **display title**, **2-column Check-in/Checkout split**, **top-3 icon amenities + `+N more`**, and **1200×630 social share card preview**). |
| 6 | **Menu Launcher & Offer Banners** | `DashboardMenuContent.vue` (156L), `OfferCard.vue` (5 uses) | Workspace Menu, Account Menu, Billing upgrades, Airbnb/Google upsells | **Partial / Stripped** (`Cards.tsx` `Cards`) | Elevated shadowed 2-up summary report cards (`Earnings` with mini chart / `Insights` with stacked home thumbnails), full-width offer banners with 56px custom illustrations (house, calendar) that open multi-step upgrade modals, and icon-leading grouped navigation rows. |
| 7 | **Catalog Media Tile Grid** | `ProductListPage.vue` (157L) | Catalog (`All`, `Places to stay`, `Services`, `Menu`), Locations grid | **Partial / Stripped** (`Cards.tsx` `Tiles`) | Full-width responsive 2–4 column image card grid (`aspect-[4/3]`, `rounded-2xl`, bordered placeholder with broken-image icon when photo missing), title + price/location subtitle + status badge, top-right `+` action and filter pills. |
| 8 | **Reorderable & Bulk-Action List Editor** | `DashboardListEditor.vue` (251L, 13 uses), `CollectionList.vue` (220L), `CollectionProductList.vue` (261L), `CollectionMoveDialog.vue`, `TenantPageSections.vue` (107L) | Website Page Sections, Menu Sections & Dishes, Blog Categories, Inquiry Form Questions, Turnover Checklist | **Partial / Stripped** (`Lists.tsx` `EditableList`) | Header with `Edit`/`Done` toggle and `+` add action; items with leading 48px thumbnail/icon; edit mode reveals multi-select checkboxes, move-to-collection modal, remove button, and up/down reorder controls; dirty-state commit via sticky footer (single batch write + readback). |
| 9 | **Categorized Icon & Card Picker** | `StayAmenityPicker.vue`, `StayAccessibilityFeatureEditor.vue` (146L), `ToggleGroupItem`, `URadioGroup variant="card"` | Listing Amenities, Room Accessibility, Property Type, Product Kind creation, House Rules, Guest Safety | **Flattened** (`CatalogForm.tsx` `ChoicePicker` uses Unicode `☑`/`☐`) | Searchable grouped sections with Lucide icons per choice, visual card/tile selection states (border highlight + check badge, not Unicode glyphs), and tri-state / toggle rows for House Rules & Guest Safety. |
| 10 | **Agenda Card & Today Feed** | `ExpoTodayEntry.vue`, `AgendaFilters.vue`, `AccountActivityCard.vue` | Workspace Today, Personal Today, Past Activity | **Partial / Stripped** (`Screen.tsx` + `Layout.tsx`) | Reusable agenda card control (guest avatar, stay/booking status, check-in/out times, quick message/detail actions, empty-state website preview card, first-run notification sheet). |

### C. Calendar & Scheduling (4 controls)

| # | Control | Vue reference (`2be970b3ebe`) | Screens placing it | Current Expo status (`4f18362e6`) | Fidelity requirements |
| --- | --- | --- | --- | --- | --- |
| 11 | **Multi-Listing Horizontal Calendar Grid** | `CalendarPage.vue` (908L) / `AllHomesScreen.tsx` (779L) | Calendar (All Homes / Places multi-row timeline) | **One-Off Screen** (`AllHomesScreen.tsx`, `PlacesScreen.tsx`) | Sticky left home/place column (thumbnail + name + min-nights), horizontally virtualized day columns with today highlight, nightly prices, draggable multi-night selection, spanning pill `ReservationBar` with channel marks (`Airbnb`/`Vrbo`/direct), mode switcher, `+`, settings cog, and booking search — exposed as a document-placed control rather than a route-specific screen. |
| 12 | **Single-Home Nightly Calendar & Pricing Inspector** | `StayNightCalendar.vue` (469L), `StayNightInspector.vue` (273L), `StayNightRangeDialog.vue`, `StayNightMinimum.vue` | Single-home calendar (`/calendar?product_id=...`), bulk night editing (`/calendar/nights`) | **Flattened / Missing** (clicking a home currently renders a 1-row `AllHomesScreen`; `DateGrid.tsx` is 33 lines) | Month / 12-month Year / List view switcher; large `rounded-2xl` day cells showing day number (struck-through when blocked), nightly price, custom min-nights badge, channel sync icon, and guest name; multi-date tap/range selection opening a **70/30 desktop right inspector pane** or **mobile bottom drawer** (`UDrawer`) to edit availability, nightly price, min-stay rule, and weekday filter, or default Pricing/Availability/Cancellation overview when no dates are selected. |
| 13 | **Appointment / Day Calendar & Session Grid** | `CalendarGrid.vue` (439L), `CalendarDayPage.vue` (143L), `calendar/sessions/[product_session_id].vue` | Non-lodging Calendar (Legal / Services / Experiences), Day detail, Session editor | **Partial / Stripped** (`BusinessCalendar.tsx`, `DateGrid.tsx`) | Scope filters (Location, Kind, Assignee), month jump, day grid with appointment count indicators, open/block range picker, and day-level booking/session list. |
| 14 | **Weekly Hours, Member Schedule & Time-Off Editor** | `MemberAvailabilityIndex.vue`, `MemberAvailabilitySection.vue`, `MemberAvailabilityLeaf.vue`, `MemberTimeOffLeaf.vue`, `MemberCalendarLeaf.vue`, `GoogleCalendarLeaf.vue`, `LocationHours` | Calendar Settings → Availability, Team Member Schedule, Location Hours, Account Calendar | **Partial / Stripped** (`Schedule.tsx`, `Hours.tsx`, `OrganizationCalendar.tsx`) | Timezone picker, per-weekday toggle + multiple `start`/`end` time ranges with native time inputs (currently plain `HH:MM` text boxes), time-off date range list, and Google Calendar busy-sync account connection. |

### D. Media, Maps & Documents (4 controls)

| # | Control | Vue reference (`2be970b3ebe`) | Screens placing it | Current Expo status (`4f18362e6`) | Fidelity requirements |
| --- | --- | --- | --- | --- | --- |
| 15 | **Photo Tour & Responsive Photo Grid Editor** | `StayPhotoGrid.vue` (266L), `DashboardGridEditor.vue` (229L), `StayPhotoRoomDialog.vue`, `DashboardCoverPhotoField.vue`, `DashboardMediaGalleryField.vue`, `locations/[slug]/photos.vue` (370L) | Listing Photo Tour (Rooms & Spaces), All Photos, Product Gallery, Location Photos | **Flattened** (`Photos.tsx` 49L; `photo-screen.ts` renders text rows & integer radio reorder) | 2–5 column responsive square photo grid (`rounded-xl`), floating `"Cover photo"` white pill on cover tile, circular `•••` per-photo menu (Make cover, Move to room, Edit caption, Delete), `"Manage photos"` bulk-select mode (move/remove multiple), room-assignment dialog, and direct reorder without leaving the grid. |
| 16 | **Media Library Picker & Uploader** | `MediaPicker.vue` (318L), `MediaLibraryGrid.vue` (280L), `DashboardMediaThumb.vue` | Every cover photo, gallery, brand logo, blog cover, and page block media slot | **Partial / Stripped** (`MediaLibrary.tsx` 60L, `LogoEditor.tsx`) | Modal/sheet with upload dropzone + searchable/filterable visual thumbnail grid (image & video), multi-select when adding to a room/gallery, alt-text inspection, and native device photo/document picker integration. |
| 17 | **Map Pin & Address Autocomplete** | `StaySetupMap.client.vue` (122L), `LocationMap`, `GooglePlacePicker.vue` (164L), `CountrySelect` | Location Address, Listing Location Pin, Google Maps integration, Guided Stay Setup | **Partial / Stripped** (`Pin.tsx`, `Pin.web.tsx`, `Place.tsx`, `PlaceSearch.tsx`) | Interactive MapLibre draggable pin map (`Pin.tsx` / `Pin.web.tsx`) synchronized with Google Places autocomplete + structured postal address fields and privacy circle toggle (approximate vs. exact pin). |
| 18 | **PDF Agreement Preparation & Signing** | `BookingAgreement`, `AgreementSignSheet`, `bookings/[type]/[id]/agreement.vue` (524L) | Listing Agreement Template, Booking Agreement Prepare & Sign | **One-Off Screen** (`AgreementPrepareScreen.tsx`, `AgreementSignScreen.tsx`) | Multi-page PDF renderer (`PdfPages.tsx`), draggable signature/initial/date field placement (`PrepareScreen`), signature pad + typed/drawn sign sheet (`SignScreen`), and signed audit trail. |

### E. Content, Rich Text & Localization (3 controls)

| # | Control | Vue reference (`2be970b3ebe`) | Screens placing it | Current Expo status (`4f18362e6`) | Fidelity requirements |
| --- | --- | --- | --- | --- | --- |
| 19 | **Website Section & Structured Block Editor** | `TenantPageEditorPage.vue` (353L), `TenantPageBlockEditorPage.vue` (317L), `TenantPageBlockItemEditor.vue` (331L), `TenantPageFieldControl.vue` (254L), `TenantPageGalleryField.vue`, `TenantPageCalculatorField.vue`, `DashboardContentPreview.vue`, `PageTasksModal.vue` | Website Pages, Page Sections, Block Fields, Block Items, Brand Navigation/Color/Logo | **Flattened / Partial** (`CatalogForm.tsx`, `Records.tsx`, `Navigation.tsx`, `PreviewScreen.tsx`) | Paired page-index + section-list split pane, typed block field controls (gallery, calculator, links, repeating items with inline add/reorder), live viewport-switching preview modal (`Desktop` / `Mobile` toggle + public URL bar), and starter palette + WCAG contrast checker (`PaletteControl`). |
| 20 | **Rich-Text Article / Blog Editor** | `BlogPostEditor.vue` (574L, TipTap), `BlogPostEditorPage.vue` (212L), `BlogPostList.vue` (301L), `PostEditorPage.vue` (289L), `PostMediaFields.vue` | Website Blog Articles, Social/Feed Posts | **Flattened** (`blog-screens.ts` exposes raw Markdown `TextInput`) | Rich formatting toolbar (headings, bold/italic, links, lists, blockquotes, inline image embeds, code) with Markdown round-trip parity, cover photo, SEO/social share card preview, status/collection pills, and publish scheduling. |
| 21 | **Per-Resource Localization Drawer & Translation Tasks** | `DashboardResourceLocalization.vue` (401L, 10 uses), `TranslationTasksModal.vue`, `website/preferences/localization.vue` (332L) | Products, Website Pages, Blog Posts, Q&A, Inquiry Form, Locations, Brand | **Partial / Stripped** (`Localization.tsx` 126L) | Top-right navbar globe/translate trigger (`Languages` icon) opening a clean modal/sheet showing language chips (published vs. draft badge), side-by-side source language reference text per field, dirty-state save, and bulk translation progress modal. |

### F. Messaging, Bookings, Commerce & Analytics (3 controls)

| # | Control | Vue reference (`2be970b3ebe`) | Screens placing it | Current Expo status (`4f18362e6`) | Fidelity requirements |
| --- | --- | --- | --- | --- | --- |
| 22 | **Reservation / Booking Detail Sheet & Itinerary** | `BookingDetails.vue` (1,450L), `ReservationItinerary.vue` (247L), `ChannelReservationSummary.vue`, `bookings/[type]/[id]/change.vue`, `deposit.vue`, `PaymentDetails.vue` | Stay Reservations, Consultation Bookings, Personal Trips, Purchases | **Flattened** (`CatalogScreen.tsx` + `Rows.tsx` + `Gallery`) | Rounded `4/3` photo carousel with prev/next arrows and pagination dots; title + status badge + housekeeping readiness indicator; overlapping guest avatar + channel badge (`Airbnb`/`Vrbo`/Blawby) + `+N` party bubble + edit button; primary Approve/Decline or Pay CTAs; **shaded 2-column Check-in / Checkout card**; before/after 2-column change-request comparison card; icon-leading action rows; itemized payment/payout breakdown; and printable/shareable itinerary. |
| 23 | **Conversation Thread, Composer & Info Sheet** | `ConversationList.vue` (526L), `ConversationThread.vue` (780L), `ConversationSheet.vue` (409L), `MessagePhotoViewer.vue`, `OrderPanel.vue`, `TurnoverChecklistSheet.vue`, `ScheduledGuestMessages.vue`, `AutomaticMessageEditorPage.vue` | Workspace Messages, Personal Messages, Automatic & Scheduled Messages | **Partial / High Parity** (`Thread.tsx` 501L, `ThreadSheet.tsx`, `ThreadOrder.tsx`, `ThreadChecklist.tsx`) | Desktop 2-pane split (filterable inbox list + live thread), day separators, inline reservation card, photo lightbox viewer, AI suggested replies, scheduled send picker, multi-photo composer, right info sheet (participants, booking summary, order panel, turnover checklist). |
| 24 | **Financial & Performance Charts (Earnings + Insights)** | `EarningsBars.vue`, `EarningsComparison.vue`, `EarningsBreakdown.vue`, `InsightsOverview.vue`, `AnalyticsTrendChart.vue` | Earnings Overview, Monthly Earnings Report, Confirmed Booking Value, Insights Overview & Metric Pages | **Flattened / One-Off** (`Cards.tsx` mini bars; `InsightsScreen.tsx` 266L) | Interactive stacked monthly bar chart (`EarningsBars` — clickable month bars, negative refund bars below zero line, Y-axis ticks, selected month pill, 5-month mobile pager), year-over-year comparison bars, horizontal **Opportunities cards** with completion progress bars, circular rating ring + star distribution, and interactive trend line chart (`AnalyticsTrendChart`). |

*(Specialized workflow wizards — `GuidedSetupShell.vue` / `GuidedStayHome.vue` / `GuidedOfferingSetup.vue`, `OnboardingStepScreen.vue`, `HostawayMigration.tsx`, and `AirbnbSync.tsx` / `IntegrationLeaf.vue` — compose controls #1, #5, #9, #15, and #17 inside a stepped progress header + footer.)*

---

## 3. Side-by-Side Visual Comparisons (Old Vue `2be970b3ebe` vs. Current Expo `4f18362e6`)

All screenshots below were captured live against the **same seeded local D1 database** (`cove-cabins`, `local:seed --lodging`) at `1440×900` (desktop) and `390×844` (mobile).

### 3.1 Listing Editor — Desktop (`Control #5` + `#2` + `#4`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Listing Editor Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/listing-editor-desktop-vue.png) | ![Current Expo Listing Editor Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/listing-editor-desktop-expo.png) |

**Regressions observed:** Segmented `Your space` / `Arrival guide` pill tabs gone; elevated shadowed Airbnb cards flattened into plain chevron rows; fanned 3-photo collage + `"2 photos"` badge replaced by blank gap + text; floating centered `"View"` pill button gone; top nav bar tabs and translate button gone.

### 3.2 Listing Editor — Mobile 390×844 (`Control #5`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Listing Editor Mobile](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/listing-editor-mobile-vue.png) | ![Current Expo Listing Editor Mobile](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/listing-editor-mobile-expo.png) |

**Regressions observed:** On mobile, the Airbnb card layout (pill tabs, elevated cards, fanned photo collage, floating `View` pill, navbar translate trigger) collapsed into an unstyled settings list with a tiny square thumbnail next to `"Photos"`.

### 3.3 All Photos Grid — Desktop (`Control #15`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue All Photos Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/all-photos-desktop-vue.png) | ![Current Expo All Photos Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/all-photos-desktop-expo.png) |

**Regressions observed:** Visual multi-column photo grid with `"Cover photo"` pill badge, circular `•••` action menus, and `"Manage photos"` bulk mode collapsed into **text-only rows** (`Photo 1 / Cover photo >`, `Photo 2 / Additional photos >`) with zero photo previews visible. Reordering photos requires opening a separate screen with an integer radio button list (`1`, `2`, …).

### 3.4 Single-Home Nightly Calendar & Pricing Inspector — Desktop (`Control #12`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Stay Night Calendar Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/stay-night-calendar-desktop-vue.png) | ![Current Expo Stay Night Calendar Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/stay-night-calendar-desktop-expo.png) |

**Regressions observed:** Clicking Cabin 01 from All Homes previously opened `StayNightCalendar.vue` (full month grid with rounded-2xl price tiles + 70/30 desktop right inspector for `Pricing`, `Availability`, `Cancellations`, and selected-night edits). On current `staging`, it renders a 1-row filtered `AllHomesScreen` strip with empty white space below and no right inspector sidebar.

### 3.5 Reservation / Booking Detail — Desktop (`Control #22`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Booking Detail Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/booking-detail-desktop-vue.png) | ![Current Expo Booking Detail Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/booking-detail-desktop-expo.png) |

**Regressions observed:** Photo carousel lost next/prev arrows and pagination dots; `"Hosted by"` line and overlapping guest avatar + channel badge + `+1` party pill disappeared; shaded 2-column Check-in / Checkout card flattened into two stacked plain rows; icon-leading arrival rows stripped.

### 3.6 Catalog Grid (`Places to stay`) — Desktop (`Control #7`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Catalog Grid Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/catalog-homes-desktop-vue.png) | ![Current Expo Catalog Grid Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/catalog-homes-desktop-expo.png) |

**Regressions observed:** Full-width 4-column card grid collapsed to a narrow left-aligned container; Cabin 01's cover image failed to display in the flex tile; card borders/icons on empty photo placeholders vanished; page title `"Catalog"` and top nav tabs disappeared.

### 3.7 Website Page & Sections Split Pane — Desktop (`Control #1` + `#8` + `#19`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Website Page Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/website-page-desktop-vue.png) | ![Current Expo Website Page Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/website-page-desktop-expo.png) |

**Regressions observed:** Master/detail split pane (`Home` index with preview eye & translate icon on left, reorderable `Sections` list on right) lost; top-left back arrow overlaps the Blawby logo; top navigation tabs missing.

### 3.8 Earnings Overview — Desktop (`Control #24`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Earnings Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/earnings-desktop-vue.png) | ![Current Expo Earnings Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/earnings-desktop-expo.png) |

**Regressions observed:** Elevated centered Performance hero card with colored legend dots (`Payments received` / `Refunds`) and chart container collapsed into unboxed left-aligned text; back arrow collides with the Blawby logo top-left; `"Payout settings"` appears twice (heading + identical row label).

### 3.9 Insights Overview — Desktop (`Control #24`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Insights Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/insights-desktop-vue.png) | ![Current Expo Insights Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/insights-desktop-expo.png) |

**Regressions observed:** Horizontal **Opportunities** cards with progress bars (`Details completed 1/2`) dropped from above the fold; elevated `Quality` card with circular 5-star rating ring and visual star breakdown flattened into unstyled plain text (`0 · 5 stars`, `0 · Below 5 stars`).

### 3.10 Workspace Menu Launcher — Desktop (`Control #6`)

| Old Vue (`2be970b3ebe`) | Current Expo (`4f18362e6`) |
| --- | --- |
| ![Old Vue Menu Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/menu-desktop-vue.png) | ![Current Expo Menu Desktop](https://raw.githubusercontent.com/andrewnx/blawby/c93db5dac1d0bb40df73bc89f1d25359023ed05b/menu-desktop-expo.png) |

**Regressions observed:** `Earnings` and `Insights` report cards lost card shadows/borders (white card on white background) and home photo thumbnail; custom house & calendar illustrations on `"Create a new listing"` and `"Never get double-booked"` vanished; leading icons on `Website`, `Locations`, `Team`, and `Connections` disappeared.

---

## 4. Recommended Implementation Order (When `#2296` Resumes)

Building these controls in **3 prioritized waves** fixes the highest-visibility regressions first while converging `Screen.tsx`, `CatalogScreen.tsx`, and the 7 one-off screens onto one unified document-placed control architecture:

1. **Wave 1 — Shared Surfaces, Shell & Listing Editor Cards**
   - Unify card elevation/borders (`ink.card` + shadow/border tokens across light & dark) and fix image sizing on React Native Web (`Tiles`, `Menu` illustrations, leading icons).
   - Finish the shared split-pane shell (`Control #1`, already underway on `claude/web-host-shell`) so top tabs, back buttons, and paired master/detail panes behave consistently.
   - Upgrade `EditorNavigationList` (`Control #5` + `#2` + `#4`) to support Airbnb `cards` variant (segmented pill tabs, fanned 3-photo collage, 2-column split summary, icon-list amenities preview, floating `View` pill, navbar translate trigger).
2. **Wave 2 — Core Host Workflows**
   - Build the reusable **Photo Grid Editor** (`Control #15`) with cover badge, tile menu, bulk select, room assignment, and visual reorder — deleting the radio-button reorder workaround in `photo-screen.ts`.
   - Restore the **Single-Home Nightly Calendar + Inspector** (`Control #12`) and convert `AllHomesScreen` (`Control #11`) into a document-placed control.
   - Build the **Reservation / Booking Detail Sheet** control (`Control #22`) with photo carousel arrows/dots, overlapping guest + channel avatar bubble, shaded 2-column Check-in/Checkout card, and change-request diff card.
3. **Wave 3 — Content, Pickers & Analytics**
   - Build interactive **Financial & Performance Charts** (`Control #24`: stacked `EarningsBars`, Opportunities progress cards, rating ring, trend chart).
   - Replace Unicode `☑`/`☐` in `ChoicePicker` with the **Categorized Icon & Card Picker** (`Control #9`).
   - Add the **Rich-Text Editor** (`Control #20`) for Blog Articles and tighten **Section / Block Editor** (`Control #19`) + **Localization Drawer** (`Control #21`).

> **Merge gate going forward:** Until all controls in this matrix reach visual parity, any screen migration PR should include an old-Vue (`2be970b3ebe`) versus new-Expo screenshot comparison (desktop + mobile) in its PR description before merge.
