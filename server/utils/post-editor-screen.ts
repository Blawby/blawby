import { publicationWallTime } from '~/server/domain/scheduled-publications'
import { formatTimestampWithZone, localDateAt, timezoneLabel } from '~/utils/timezone'
import { publicationChannels, publicationInstruction, publicationInstructions, type PublicationCode } from '~/server/utils/post-publication-feedback'
import { photoUpload } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { dashboardOrigin } from '~/server/utils/dashboard-notification-links'
import { dashboardLocationQuery, prepareOrganizationLocations, type DashboardOrganizationRow, type MemberPane } from '~/server/utils/dashboard-context'
import { catalogPreview } from '~/server/utils/dashboard-editor-resources'
import { applicationLocale, sourceLocaleFromRows, sourceLocaleQuery, translationControl } from '~/server/utils/localization'
import { BATCH_VIEWER, isOrganizationWideRole } from '~/server/utils/member-access'
import { announcementQuery, type AnnouncedProduct } from '~/server/domain/opportunities'
import { groupMediaPlacements, mediaPlacementsQuery } from '~/server/utils/media-asset-manager'
import { preparePost } from '~/server/utils/post-management'
import { prepareSocialConnections, presentSocialConnections, SOCIAL_CAPTION_LIMITS } from '~/server/utils/social-publication'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformLocale, platformText } from '~/shared/platform-locales'
import type { ProductKind } from '~/shared/product-details'
import { POST_BODY_MAX, POST_CALL_TO_ACTION_LABEL_MAX, POST_TITLE_MAX } from '~/shared/posts'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'

const CHANNEL_NAMES = { facebook: 'Facebook', instagram: 'Instagram', discord: 'Discord' } as const

const ANNOUNCEMENT_LEADS: Partial<Record<ProductKind, [added: string, updated: string]>> = {
  dish: ['cms_metadata.announce.new_on_our_menu', 'cms_metadata.announce.updated_on_our_menu'],
  service: ['cms_metadata.announce.new_in_our_practice', 'cms_metadata.announce.updated_in_our_practice'],
}

/** What a post about the changed offerings starts as: their names, one item's own description, and their photos. */
interface AnnouncementDraft { title: string; body: string; media: Array<{ asset_id: string; kind: 'image' | 'video'; url: string | null }> }

function announcementDraft(products: AnnouncedProduct[], language: string, mediaRows: unknown[]): AnnouncementDraft | null {
  const [first] = products
  if (!first) return null
  const added = products.filter(product => product.added)
  const named = added.length ? added : products
  const kind = named.every(product => product.kind === named[0]!.kind) ? named[0]!.kind : null
  const [newKey, updatedKey] = (kind && ANNOUNCEMENT_LEADS[kind]) || ['cms_metadata.announce.new_with_us', 'cms_metadata.announce.updated_with_us'] as const
  // The post is public, so it is written in the website's language; a language with no catalog gets the names alone.
  const names = new Intl.ListFormat(language).format(named.map(product => product.name))
  const lead = platformLocale(language) ? platformText(language, added.length ? newKey : updatedKey, { names }) : names
  const only = named.length === 1 ? named[0]! : null
  const placements = groupMediaPlacements(mediaRows)
  const media = named.flatMap((product) => {
    const items = (placements.get(product.id) ?? []).filter(item => item.kind === 'image' || item.kind === 'video')
      .sort((a, b) => a.slot === b.slot ? a.sort_order - b.sort_order : a.slot === 'image' ? -1 : 1)
    return (only ? items : items.slice(0, 1)).map(item => ({ asset_id: item.asset_id, kind: item.kind as 'image' | 'video', url: item.thumbnail_url ?? (item.kind === 'image' ? item.public_url : null) }))
  })
  // A channel takes photos or one video, not both, and at most ten.
  const unique = [...new Map(media.map(item => [item.asset_id, item])).values()]
  const images = unique.filter(item => item.kind === 'image')
  return { title: (only?.name ?? '').slice(0, POST_TITLE_MAX), body: [lead, only?.description?.trim()].filter(Boolean).join('\n\n'),
    media: images.length ? images.slice(0, 10) : unique.slice(0, 1) }
}

/**
 * One social post: its photo, caption and link, then where it is published. Saving makes or changes the draft; each destination row publishes the
 * saved post. The post, the business's locations and its channels are read in the screen's one batch.
 */
export function postEditorScreenPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const postId = typeof query.post_id === 'string' ? query.post_id : ''
  const creating = postId === 'new'
  if (!postId) throw new HTTPError({ statusCode: 400, message: 'A post is required' })
  const queryLocationId = typeof query.location_id === 'string' && query.location_id.trim() ? query.location_id.trim() : null
  const saved = creating ? null : preparePost({ sql: BATCH_VIEWER.organization }, postId, BATCH_VIEWER)
  const locations = prepareOrganizationLocations(BATCH_VIEWER)
  const scoped = !saved && queryLocationId ? dashboardLocationQuery({ id: queryLocationId }, { sql: BATCH_VIEWER.organization }, BATCH_VIEWER) : null
  const connections = prepareSocialConnections({ sql: BATCH_VIEWER.organization },
    saved ? saved.queries[0] : scoped ? { query: `SELECT organization_id, id AS location_id FROM (${scoped.query})`, params: scoped.params } : undefined)
  // A post started from a catalog change opens written from that change, read with the rest of the screen.
  const announced = creating && query.announce !== undefined ? announcementQuery({ sql: BATCH_VIEWER.organization }, new Date()) : null
  const announcement = announced ? [announced, sourceLocaleQuery({ sql: BATCH_VIEWER.organization }), mediaPlacementsQuery({ organizationId: { sql: BATCH_VIEWER.organization }, ownerType: 'product',
    slot: ['image', 'gallery'], owners: { sql: `SELECT id FROM (${announced.query})`, params: announced.params } })] : []
  return { slug, statements: [...saved?.queries ?? [], ...locations.queries, ...connections.queries, ...announcement], read: async ({ env, organization, rows }) => {
    const post = saved ? await saved.read(rows.slice(0, saved.queries.length), env) : null
    if (!creating && !post) throw new HTTPError({ statusCode: 404, message: 'Post not found' })
    const offset = saved?.queries.length ?? 0
    const places = locations.read(rows.slice(offset, offset + locations.queries.length), organization.id).locations
    const channels = presentSocialConnections(organization.id, { dashboardBase: dashboardOrigin(env, { orgSlug: organization.slug, locationSlug: null }) },
      connections.read(rows.slice(offset + locations.queries.length), organization.id)).channels
    const [changes, source, photos] = rows.slice(offset + locations.queries.length + connections.queries.length)
    const draft = changes ? announcementDraft(changes.results as AnnouncedProduct[], sourceLocaleFromRows(organization.id, source!.results).locale, photos!.results) : null
    return postEditorDocument(event, slug, organization, queryLocationId, post, places, channels, query.publish_failure, query.schedule === 'true', query.publication_id, draft)
  } }
}

type SavedPost = NonNullable<Awaited<ReturnType<ReturnType<typeof preparePost>['read']>>>

function postEditorDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, queryLocationId: string | null, post: SavedPost | null,
  places: Array<{ id: string; title: string }>, channels: ReturnType<typeof presentSocialConnections>['channels'], failure: unknown, editSchedule: boolean, publicationId: unknown,
  draft: AnnouncementDraft | null): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}/posts`
  const list = `/dashboard/${encodeURIComponent(slug)}/website/posts`
  const locationId = post ? post.location_id : queryLocationId
  const tail = queryLocationId ? `?${new URLSearchParams({ location_id: queryLocationId })}` : ''
  const failures = new Map<string, PublicationCode>()
  if (typeof failure === 'string') {
    for (const entry of failure.split(',')) {
      const [channel, code] = entry.split(':')
      if (channel && code && Object.hasOwn(publicationChannels, channel) && Object.hasOwn(publicationInstructions, code)) failures.set(channel, code as PublicationCode)
    }
  }
  const upload = photoUpload(locale, organization.id)
  const media = post?.media ?? []
  const targets: Record<string, Record<string, string>> = { organization: { channel: 'organization' } }
  for (const channel of channels) {
    if (channel.connected && !channel.problems.length && channel.target_id && channel.connection_revision) {
      targets[channel.channel] = { channel: channel.channel, target_id: channel.target_id, connection_revision: channel.connection_revision }
    }
  }
  const scheduled = post?.publication_schedule
  // Once its time has passed, a schedule shows each destination's own state, such as Instagram still processing.
  const pending = scheduled?.status === 'scheduled' && Date.parse(scheduled.published_at) > Date.now()
  const destinationName = (channel: string) => channel === 'organization' ? t('website') : CHANNEL_NAMES[channel as keyof typeof CHANNEL_NAMES]
  if (typeof publicationId === 'string') {
    const publication = post?.publications.find(item => item.id === publicationId)
    if (!post || !publication) throw new HTTPError({ statusCode: 404, message: 'Publication not found' })
    return { title: t('refresh_status'), presentation: dashboardPresentation, back_to: `${list}/${encodeURIComponent(post.id)}${tail}`,
      lead: t('post_find_on_destination', { value_1: destinationName(publication.channel) }),
      fields: [{ key: 'provider_post_id', kind: 'text', label: t('post_destination_id'), value: publication.provider_post_id ?? '', trim: true }],
      rows: [], save_label: t('refresh_status'), cancel_label: t('cancel'), allow_unchanged: true, require_valid_save: true,
      commit: { kind: 'submit_request', path: `${api}/${encodeURIComponent(post.id)}/publish`, method: 'POST',
        base: { updated_at: post.updated_at, publication_id: publication.id }, return_to: `${list}/${encodeURIComponent(post.id)}${tail}` } }
  }
  if (editSchedule) {
    if (!post) throw new HTTPError({ statusCode: 404, message: 'Post not found' })
    const here = `${list}/${encodeURIComponent(post.id)}`
    const savedTargets = pending ? scheduled.targets ?? [] : []
    // A saved destination is offered as its channel is connected now: the revision it was saved with stops publishing once the channel is reconnected.
    const available = [...savedTargets.map(saved => targets[saved.channel] ?? saved), ...Object.values(targets).filter(target => {
      if (savedTargets.some(saved => saved.channel === target.channel)) return false
      if (target.channel === 'organization') return post.status !== 'published'
      const existing = post.publications.find(publication => publication.channel === target.channel)
      return !existing || (existing.target_id === target.target_id && (existing.state === 'preparing'
        || (existing.state === 'failed' && existing.code !== 'provider_unreachable')))
    })]
    return { title: t('schedule_publication'), presentation: dashboardPresentation, back_to: here,
      fields: [
        { key: 'published_at', kind: 'datetime', label: t('publication_date'), hint: timezoneLabel(organization.timezone), value: publicationWallTime(pending ? scheduled.published_at : null, organization.timezone), today: localDateAt(new Date(), organization.timezone) },
        { key: 'schedule_channels', kind: 'tags', choice_style: 'chips', label: t('publish_to'), value: '',
          values: savedTargets.map(target => target.channel),
          choices: available.map(target => ({ value: target.channel!, label: destinationName(target.channel!) })) },
      ], rows: [], save_label: t('schedule_publication'), cancel_label: t('cancel'), require_valid_save: true,
      commit: { kind: 'submit_request', path: `${api}/${encodeURIComponent(post.id)}/publish`, method: 'POST',
        base: { updated_at: post.updated_at, targets: available }, return_to: here } }
  }
  const retry = post ? [...failures].flatMap(([channel, code]) => {
    if (code === 'removed' || code === 'target_conflict' || code === 'provider_unreachable' || channel === 'organization' && post.status === 'published' ||
      post.publications.some(publication => publication.channel === channel && (publication.state === 'published' || publication.state === 'publishing'))) return []
    return targets[channel] ? [targets[channel]!] : []
  }) : []
  // An announcement starts on every connected destination that can take it; Instagram needs a photo.
  const selected = draft ? Object.keys(targets).filter(value => value !== 'instagram' || draft.media.length) : ['organization']
  // Its caption starts within the shortest limit among them.
  const captionMax = Math.min(POST_BODY_MAX, ...Object.entries(SOCIAL_CAPTION_LIMITS).flatMap(([channel, limit]) => selected.includes(channel) ? [limit] : []))
  const fields: CatalogField[] = [
    { key: 'media', label: t('photos_and_video'), kind: 'photos', value: '', optional: true, values: draft ? draft.media.map(item => item.asset_id) : media.map(item => item.asset_id), upload,
      entry: { key: 'asset_id', first: { slot: 'cover' }, rest: { slot: 'gallery' } },
      display_urls: Object.fromEntries(draft ? draft.media.flatMap(item => item.url ? [[item.asset_id, item.url]] : [])
        : media.flatMap(item => { const url = item.thumbnail_url ?? (item.kind === 'image' ? item.public_url : null); return url ? [[item.asset_id, url]] : [] })) },
    { key: 'body', label: t('caption'), kind: 'textarea', value: post?.body ?? draft?.body.slice(0, captionMax) ?? '', placeholder: t('write_a_caption'), optional: true, remaining_label: t('available'), max_length: POST_BODY_MAX, selected_limits: { field: 'targets', choices: post ? retry.map(target => target.channel!) : undefined, values: SOCIAL_CAPTION_LIMITS, call_to_action: { label: 'call_to_action.label', url: 'call_to_action.url' } } },
    { key: 'title', label: t('headline'), kind: 'text', value: post?.title ?? draft?.title ?? '', optional: true, trim: true, max_length: POST_TITLE_MAX },
    { key: 'call_to_action.label', label: t('link_button_label'), kind: 'text', value: post?.call_to_action?.label ?? '', optional: true, trim: true, max_length: POST_CALL_TO_ACTION_LABEL_MAX },
    { key: 'call_to_action.url', label: t('link_destination'), kind: 'text', value: post?.call_to_action?.url ?? '', optional: true, trim: true, placeholder: t('https_or_tel_66') },
    { key: 'location_id', label: t('location'), kind: 'select', value: locationId ?? '', optional: true, empty_as_null: true,
      choices: [{ value: '', label: t('whole_website') }, ...places.map(place => ({ value: place.id, label: place.title }))] },
    ...!post ? [{ key: 'targets', label: t('publish_to'), kind: 'tags' as const, choice_style: 'chips' as const, value: '', optional: true, display_only: true as const,
      values: selected,
      choices: Object.keys(targets).map(value => ({ value, label: value === 'organization' ? t('website') : CHANNEL_NAMES[value as keyof typeof CHANNEL_NAMES] })) }] : [],
  ]

  const destinations: CatalogRow[] = []
  if (post) {
    const savedPath = `${list}/${encodeURIComponent(post.id)}${tail}`
    const publish = (label: string, destinations: Record<string, string>[]): CatalogRow['action'] => ({ kind: 'request', label, return_to: savedPath,
      requests: [{ path: `${api}/${encodeURIComponent(post.id)}/publish`, method: 'POST', body: { updated_at: post.updated_at, targets: destinations } }] })
    const live = post.status === 'published'
    destinations.push({ id: 'organization', group: 'publish', label: t('website'), icon: 'globe', status: live ? 'success' : undefined,
      summary: live ? t('published_on_value_1', { value_1: t('website') }) : t('not_published'),
      ...(failures.has('organization') ? { status: 'error' as const, lines: [publicationInstruction(locale, failures.get('organization')!, t('website'))] } : {}), ...(live && post.canonical_url ? { external_url: post.canonical_url } : {}),
      ...(!live && !failures.has('organization') ? { action: publish(t('publish_to_value_1', { value_1: t('website') }), [targets.organization!]) } : {}) })
    for (const channel of channels) {
      const name = CHANNEL_NAMES[channel.channel]
      const publication = post.publications.find(item => item.channel === channel.channel)
      const unconfirmed = publication?.state === 'publishing' || publication?.state === 'failed' && publication.code === 'provider_unreachable'
      const blocked = !channel.connected || channel.problems.length > 0
      const code = failures.get(channel.channel) ?? (publication?.state === 'failed' && publication.code && Object.hasOwn(publicationInstructions, publication.code) ? publication.code as PublicationCode : undefined)
      const reason = code ? publicationInstruction(locale, code, name) : undefined
      if (blocked && !publication) {
        destinations.push({ id: channel.channel, group: 'publish', label: name, summary: reason || channel.problems.map(problem => publicationInstruction(locale, problem.code, name)).join(' · '),
          ...(code ? { status: 'error' as const } : {}),
          ...(!channel.connected || channel.problems.some(problem => problem.code === 'account_unlinked' || problem.code === 'connection_incomplete') ? { external_url: channel.connect_url } : {}) })
        continue
      }
      const state = publication?.state
      destinations.push({ id: channel.channel, group: 'publish', label: name, ...(channel.target_name ? { value: channel.target_name } : {}),
        status: state === 'published' ? 'success' : unconfirmed || state === 'failed' || code ? 'error' : undefined,
        summary: state === 'published' ? t('live') : unconfirmed ? t('not_confirmed_yet') : state === 'removed' ? t('removed_from_the_channel')
          : state === 'preparing' ? t(post.media.some(item => item.kind === 'video') ? 'instagram_is_processing_the_video' : 'instagram_is_processing_the_photos') : t('not_published'),
        lines: [publication?.message ?? '', reason ?? '', publication?.local_content_changed ? t('the_post_changed_here_after_it_was_sent_the_external_post_was_not_edited') : ''].filter(Boolean),
        ...(publication?.public_url ? { external_url: publication.public_url } : {}),
        ...(unconfirmed && publication ? { to: `${list}/${encodeURIComponent(post.id)}/publications/${encodeURIComponent(publication.id)}${tail}` } : {}),
        ...(!blocked && !failures.has(channel.channel) && (!publication || state === 'failed' && code !== 'provider_unreachable') && channel.target_id && channel.connection_revision
          ? { action: publish(t('publish_to_value_1', { value_1: name }), [targets[channel.channel]!]) } : {}) })
    }
    if (scheduled) {
      for (const row of destinations) {
        const outcome = scheduled.outcomes?.find(item => item.channel === row.id)
        if (pending && !row.to && scheduled.targets?.some(item => item.channel === row.id)) row.summary = t('scheduled')
        if (outcome?.status === 'failed' || outcome?.status === 'skipped') {
          // The website has no receipt: its live state is the post's own.
          const live = row.id === 'organization' ? post.status === 'published' : post.publications.find(item => item.channel === row.id)?.state === 'published'
          if (!live) {
            if (!row.to) row.summary = t('failed')
            row.lines = [...row.lines ?? [], ...(outcome.message && !row.to ? [outcome.message] : [])]
          }
        }
        if (pending) delete row.action
      }
    }
    destinations.push({ id: 'schedule', group: 'publish', label: t('schedule_publication'),
      // One line, so the row says when: a row shows its value in place of its summary.
      ...(scheduled ? { summary: `${t(scheduled.status)} · ${formatTimestampWithZone(scheduled.published_at, locale, organization.timezone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` } : {}),
      to: `${list}/${encodeURIComponent(post.id)}/schedule` })
    if (pending && scheduled.targets?.length) destinations.push({ id: 'publish-now', group: 'publish', label: t('publish_now'),
      needs_saved: t('save_changes'), action: publish(t('publish_now'), scheduled.targets) })
    if (pending) destinations.push({ id: 'cancel-schedule', group: 'publish', label: t('cancel_publication_schedule'),
      action: { kind: 'request', label: t('cancel_publication_schedule'), return_to: savedPath,
        requests: [{ path: `${api}/${encodeURIComponent(post.id)}/publish`, method: 'POST', body: { updated_at: post.updated_at, cancel: true } }] } })
    if (retry.length && !pending) destinations.push({ id: 'publish-again', group: 'publish', label: t('post_publish_again'), button: 'primary',
      needs_saved: t('save_changes'), action: publish(t('post_publish_again'), retry) })
  }
  if (!post) {
    for (const channel of channels) {
      if (!channel.connected && channel.connect_url) destinations.push({ id: channel.channel,
        label: t('connect_value_1', { value_1: CHANNEL_NAMES[channel.channel] }), external_url: channel.connect_url })
    }
  }
  // A draft or scheduled post can be removed here; the delete operation is the owners' and admins'. It leaves what a channel already shows.
  const publishedOn = post?.publications.filter(publication => publication.state === 'published').map(publication => CHANNEL_NAMES[publication.channel]) ?? []
  const remove: CatalogRow[] = post && post.status !== 'published' && isOrganizationWideRole(organization.role)
    ? [{ id: 'delete', group: 'publish', label: t('delete_post'), action: { kind: 'request', label: t('delete_post'), return_to: `${list}${tail}`,
      requests: [{ path: `${api}/${encodeURIComponent(post.id)}`, method: 'DELETE' }],
      confirm: { title: t('delete_this_post'), detail: publishedOn.length ? `${t('post_delete_stays_published_on_value_1', { value_1: new Intl.ListFormat(locale, { type: 'conjunction' }).format(publishedOn) })} ${t('this_cannot_be_undone')}` : t('this_cannot_be_undone'), confirm_label: t('delete_post'), cancel_label: t('keep_post') } } }]
    : []
  const view = post ? post.status === 'published' ? post.canonical_url : post.preview_url : null

  const feedback = post && failures.size ? [
    ...post.status === 'published' ? [t('published_on_value_1', { value_1: t('website') })] : [],
    ...[...failures].map(([channel, code]) => {
      const name = channel === 'organization' ? t('website') : CHANNEL_NAMES[channel as keyof typeof CHANNEL_NAMES]
      const publication = post.publications.find(item => item.channel === channel)
      const status = publication?.state === 'publishing' || code === 'provider_unreachable' ? 'not_confirmed_yet' : 'not_published'
      return `${name} · ${t(status)}. ${publicationInstruction(locale, code, name)}`
    }),
  ].join('\n') : undefined
  return { title: post ? t('post') : t('new_post'), lead: feedback, presentation: dashboardPresentation, fields,
    ...(post ? { groups: [{ id: 'publish', label: t('publish_to') }] } : {}),
    rows: [...destinations,
      ...view ? [{ id: 'preview', group: 'publish', label: t('preview'), to: `${list}/${encodeURIComponent(post!.id)}?${new URLSearchParams({ ...queryLocationId ? { location_id: queryLocationId } : {}, editMode: 'preview', previewViewport: 'desktop' })}` }] : [],
      ...post?.canonical_url ? [{ id: 'view', group: 'publish', label: t('view'), external_url: post.canonical_url }] : [], ...remove],
    ...!post ? { require_one_of: ['title', 'body', 'media', 'call_to_action.url'], publish: { label: t('publish'), path: `${api}/{id}/publish`, id_key: 'post.id', revision_key: 'post.updated_at',
      any_content: ['body', 'media', 'call_to_action.url'], targets: { field: 'targets', values: targets } } } : {},
    allow_unchanged: Boolean(post ?? draft), require_valid_save: true, save_in_header: true,
    save_label: post?.status === 'published' ? t('save_changes') : t('save_draft'),
    commit: post
      ? { kind: 'submit_request', path: `${api}/${encodeURIComponent(post.id)}`, method: 'PATCH', base: { updated_at: post.updated_at } }
      : { kind: 'submit_request', path: api, method: 'POST', idempotency_key: 'idempotency_key', id_key: 'post.id', return_to: `${list}/{id}${tail}` },
    ...(post ? { preview: catalogPreview(locale, t('value_1_preview', { value_1: post.title || t('post') }), view, true), localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'content_document' as const, resource_id: post.id, resource_label: post.title ?? post.id,
      settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      fields: [{ key: 'title', label: t('title'), source: post.title }, { key: 'summary', label: t('caption'), source: post.body, multiline: true, rows: 6 },
        ...post.call_to_action ? [{ key: 'metadata.call_to_action.label', label: t('link_button_label'), source: post.call_to_action.label }] : []] } } : {}) }
}
