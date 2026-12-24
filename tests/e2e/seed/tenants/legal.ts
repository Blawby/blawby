import type { CreateTenant } from '../seed.ts'
import { SEED_SUBDOMAINS, type SeedTenant } from '../manifest.ts'
import { seedArticle, everyDay, publishProfile, recordProduct, seedLocation, seedMedia, setWorkingHours, toolFor } from './common.ts'

const ATTORNEY_ID = 'user-e2e-ncls-owner'

// Harbor Legal Aid is a fictional nonprofit practice on the Blawby template:
// one Raleigh office, two attorneys and practice areas clients request
// consultations for.
export async function seedLegal(createTenant: CreateTenant): Promise<SeedTenant> {
  const { owner, tenant, location_id } = await createTenant({
    key: 'legal', name: 'Harbor Legal Aid', slug: 'harbor-legal-aid', subdomain: SEED_SUBDOMAINS.legal,
    vertical: 'service', currency: 'USD', timezone: 'America/New_York', subscription: 'growth',
  })
  try {
    const tool = toolFor(owner, tenant)
    const office = await seedLocation(tool, tenant, 'raleigh', {
      title: 'Raleigh Office', email: 'raleigh@harbor-legal.example', phone: '+19195550123', hours: everyDay(9, 17, [1, 2, 3, 4, 5]),
      address: { regionCode: 'US', addressLines: ['200 Fayetteville Street'], locality: 'Raleigh', administrativeArea: 'NC', postalCode: '27601' },
    }, location_id)

    const attorneyMemberId = tenant.memberIds[ATTORNEY_ID]
    if (!attorneyMemberId) throw new Error('The Harbor Legal Aid attorney is not a member')
    await setWorkingHours(tool, attorneyMemberId, 'America/New_York', [1, 2, 3, 4, 5], '09:00', '17:00')
    await publishProfile(tool, attorneyMemberId, 'Dana Brooks, Esq.', 'Dana represents families in custody, support and divorce matters.')

    // Its buttons use the site's accent colour.
    await tool('update_organization_settings', { button_color: 'accent' })
    const { job: staffAttorneyDraft } = await tool<{ job: { id: string; slug: string; title: string; updated_at: string } }>('create_career_job', {
      job: {
        slug: 'staff-attorney',
        title: 'Staff Attorney',
        summary: 'Join our legal team.',
        applicant_country: 'United States',
        employment_type: 'full_time',
        workplace_type: 'remote',
        description: 'Represent clients and support the legal team.',
      },
    })
    const { job: staffAttorney } = await tool<{ job: { id: string; slug: string; title: string; status: string; updated_at: string } }>('set_career_job_status', {
      job_id: staffAttorneyDraft.id, updated_at: staffAttorneyDraft.updated_at, status: 'published',
    })
    if (staffAttorney.status !== 'published') throw new Error('The seeded staff attorney role was not published')
    tenant.careerJobs.staffAttorney = { id: staffAttorney.id, slug: staffAttorney.slug, title: staffAttorney.title }
    const logo = await seedMedia(owner, tenant, 'logo', 'office.avif', 'Harbor Legal Aid')
    await tool('set_media', { placement: { owner_type: 'organization', owner_id: tenant.organizationId, slot: 'logo' }, asset_ids: [logo.id] })
    const officeImage = await seedMedia(owner, tenant, 'office', 'office.avif', 'The Raleigh office reception')
    await seedMedia(owner, tenant, 'attorney', 'portrait.avif', 'Dana Brooks')

    const practiceArea = async (key: string, name: string, path: string, summary: string) => {
      const { product } = await tool<{ product: { id: string; slug: string; name: string; kind: string } }>('create_product', {
        kind: 'service', name, description: summary, active: true, idempotency_key: `seed-legal-${key}`,
        variants: [{ name: 'Consultation', prices: [{ unit_amount: 0, currency: 'USD' }] }],
        booking: {
          location_id: office.id, duration_minutes: 60, default_capacity: 1, confirmation_mode: 'review',
          scheduling_mode: 'provider', assigned_member_id: attorneyMemberId,
          weekly_slots: [1, 2, 3, 4, 5].flatMap(weekday => ['10:00', '14:00'].map(start_time => ({ weekday, start_time }))),
        },
        page: {
          path, title: name, summary,
          blocks: [
            { type: 'hero', data: { title: name, subtitle: summary } },
            { type: 'markdown', data: { editor_mode: 'rich', markdown: `Our attorneys help clients with ${name.toLowerCase()} matters across Wake County. Request a consultation and an attorney will review it within two business days.` } },
          ],
        },
      })
      await tool('set_product_location', { product_id: product.id, location_id: office.id, active: true, published: true })
      await tool('set_product_publication', { product_id: product.id, published: true })
      return recordProduct(tenant, key, product)
    }
    const familyLaw = await practiceArea('family-law', 'Family Law', '/services/family', 'Custody, child support, divorce and protective orders.')
    await practiceArea('housing', 'Housing Law', '/services/housing', 'Eviction defense and tenant rights.')
    // The practice once booked through an outside scheduler; its link stays saved after moving to native consultations.
    await tool('set_consultation_mode', { mode: 'external_url', external_url: 'https://scheduler.example/harbor-legal-aid' })
    await tool('set_consultation_mode', { mode: 'native' })

    // Family law has a photo and a gallery of seven more; its page shows them.
    await tool('set_media', { placement: { owner_type: 'product', owner_id: familyLaw.id, slot: 'image' }, asset_ids: [officeImage.id] })
    const galleryFiles: Array<[string, string]> = [['class.avif', 'A client meeting'], ['dish.avif', 'The waiting room'], ['room.avif', 'The conference room'], ['venue.avif', 'The library'], ['social.avif', 'Our community clinic'], ['poster.avif', 'The front desk'], ['portrait.avif', 'An attorney at work']]
    const gallery: string[] = []
    for (const [index, [file, altText]] of galleryFiles.entries()) gallery.push((await seedMedia(owner, tenant, `family-gallery-${index + 1}`, file, altText)).id)
    await tool('set_media', { placement: { owner_type: 'product', owner_id: familyLaw.id, slot: 'gallery' }, asset_ids: gallery })

    // What consultations cost, with the questions clients ask on that page.
    await tool('create_site_page', {
      path: '/pricing', title: 'Pricing', page_type: 'custom', locale: 'en',
      blocks: [
        { type: 'hero', data: { title: 'Pricing', subtitle: 'Free consultations for clients who qualify for legal aid.' } },
        { type: 'faq', data: { source: 'page_qa', title: 'Questions about cost' } },
      ],
    })

    // The home page asks for a consultation, beside a photo of the office.
    const { pages } = await tool<{ pages: Array<{ id: string; path: string }> }>('list_site_pages', { locale: 'en' })
    const home = pages.find(page => page.path === '/')
    if (!home) throw new Error('Harbor Legal Aid has no home page')
    const { page } = await tool<{ page: { document: { id: string }; blocks: Array<{ id: string; type: string; updated_at: string; data: { title?: string } }> } }>('get_site_page', { variant_id: home.id })
    const hero = page.blocks.find(block => block.type === 'hero')
    if (!hero) throw new Error('Harbor Legal Aid\'s home page has no hero')
    await tool('replace_content_block', {
      block_id: hero.id, updated_at: hero.updated_at,
      data: { title: hero.data.title ?? 'Harbor Legal Aid', subtitle: 'Free legal help for families in Wake County.', cta_label: 'Request a consultation', cta_url: '/schedule' },
    })
    await tool('append_content_block', {
      document_id: page.document.id, type: 'contact_cta',
      data: { title: 'Talk to an attorney', description: 'Request a free consultation about your situation.', label: 'Request a consultation', url: '/schedule' },
      media: [{ asset_id: officeImage.id, slot: 'gallery' }],
    })
    const { category } = await tool<{ category: { id: string } }>('create_article_category', { collection: 'blog', name: 'Client guides' })
    await tool('create_site_page', { path: '/blog', title: 'Legal guides', summary: 'Practical information from our legal team.', blocks: [] })
    await seedArticle(tool, category.id, 'Preparing for your legal consultation', 'Bring the documents relevant to your matter and a list of questions for your attorney. Our legal team will explain the next steps during your consultation.')
    return tenant
  } finally { await owner.dispose() }
}
