#!/usr/bin/env node
// Prepare reviewable states in the existing legal demo through the product APIs.
// Uses the existing canary login, and the existing App Store review login to accept its legal staff invitation.
// Does not rewrite published site content.
// corepack yarn test:mcp:legal --base-url https://staging.blawby.com
import { credentialSession } from './utils/e2e-auth.mjs'
import { BASE_URL, mcp, run, toolData } from './utils/mcp-check.mjs'

function expectSuccess(label, response) {
  if (response.status !== 200 || !response.body?.result || response.body.result.isError === true) {
    throw new Error(`${label} failed: ${JSON.stringify(response.body)}`)
  }
  return toolData(response.body)
}

async function main() {
  const email = process.env.CANARY_LOGIN_EMAIL
  const password = process.env.CANARY_LOGIN_PASSWORD
  if (!email || !password) throw new Error('Set CANARY_LOGIN_EMAIL and CANARY_LOGIN_PASSWORD')
  const headers = await credentialSession(BASE_URL, { email, password })
  const response = await fetch(`${BASE_URL}/api/account/organizations?onboarding_status=active`, { headers })
  if (response.status !== 200) throw new Error(`Demo memberships returned ${response.status}`)
  const { organizations } = await response.json()
  const organization = organizations.find(row => row.slug === 'cedar-legal-demo')
  if (!organization?.member_id) throw new Error('The canary does not own an active legal demo membership')
  const CEDAR_ORG_ID = organization.id
  expectSuccess('select legal workspace', await mcp(headers, 'set_workspace_context', { organization_id: CEDAR_ORG_ID }))
  const settings = expectSuccess('read legal demo settings', await mcp(headers, 'get_organization_settings')).settings
  if (settings.subdomain !== 'cedar-legal' || settings.vertical !== 'service') throw new Error('The target is not the existing legal demo')
  const locations = expectSuccess('read legal offices', await mcp(headers, 'list_locations')).locations
  const office = locations.find(location => location.id === 'loc-abce1341-c462-4e8d-ab8c-f4f6657f07cf')
  if (!office) throw new Error('The existing demo office is missing')
  const CEDAR_LOCATION_ID = office.id
  expectSuccess('select legal office', await mcp(headers, 'set_workspace_context', { organization_id: CEDAR_ORG_ID, location_id: CEDAR_LOCATION_ID }))
  // The location editor reads its gallery, separately from the public hero.
  // Attach preserves every other saved office photo and reuses this asset on rerun.
  const savedOffice = expectSuccess('read office media', await mcp(headers, 'get_location', { location_id: CEDAR_LOCATION_ID })).location
  let officePhoto = savedOffice.media.find(item => item.slot === 'hero' && item.kind === 'image')?.asset_id
  if (!officePhoto) {
    const imported = expectSuccess('import office gallery photo', await mcp(headers, 'save_media_attachment', {
      file: { download_url: 'https://media.blawby.com/demo/cedar/raleigh-office.jpg', file_id: 'raleigh-office', file_name: 'raleigh-office.jpg', mime_type: 'image/jpeg' },
      idempotency_key: 'cedar-legal:office-gallery', description: 'Law office building and reception',
    }))
    officePhoto = imported.asset_id
  }
  if (!officePhoto) throw new Error('The office photo was not imported')
  expectSuccess('attach office gallery photo succeeds', await mcp(headers, 'attach_media', {
    placement: { owner_type: 'business_location', owner_id: CEDAR_LOCATION_ID, slot: 'gallery' },
    asset_id: officePhoto,
  }))
  const galleryQuery = new URLSearchParams({ org: 'cedar-legal-demo', document: 'true', view: 'locations', leaf: 'photos', location_slug: savedOffice.slug })
  const galleryResponse = await fetch(`${BASE_URL}/api/dashboard/catalog?${galleryQuery}`, { headers })
  if (galleryResponse.status !== 200) throw new Error(`Office media screen returned ${galleryResponse.status}`)
  const gallery = await galleryResponse.json()
  if (!gallery.fields?.some(field => field.kind === 'photos' && field.values?.includes(officePhoto))) {
    throw new Error('The office Media screen did not contain the saved gallery photo')
  }
  console.log(`Verified ${BASE_URL}/dashboard/cedar-legal-demo/locations/${savedOffice.slug}/photos: office gallery photo`)

  // Keep an unpublished guide in the existing workspace, without removing a
  // published practice area or creating another organization.
  const setup = expectSuccess('create incomplete practice-area guide', await mcp(headers, 'create_product', {
    kind: 'service', name: 'Estate planning consultation draft', active: false,
    page: { title: 'Estate planning consultation draft', blocks: [] },
    idempotency_key: 'cedar-legal:incomplete-practice-area',
  })).product
  if (!setup?.id) throw new Error('The incomplete practice area has no product id')
  const setupQuery = new URLSearchParams({ org: 'cedar-legal-demo', product_id: setup.id })
  const setupPath = `${BASE_URL}/api/dashboard/onboarding/offering?${setupQuery}`
  const readGuide = async (step) => {
    const response = await fetch(`${setupPath}${step ? `&step=${step}` : ''}`, { headers })
    if (response.status !== 200) throw new Error(`Practice-area guide returned ${response.status}`)
    return response.json()
  }
  const answers = {
    description: { description: 'Discuss estate planning goals with an attorney in a private consultation.' },
    meeting: { meeting: CEDAR_LOCATION_ID },
    attorney: { attorney: organization.member_id },
  }
  // Resume from persisted progress, preserving answers completed on an earlier run.
  const visited = new Set()
  while (true) {
    const guide = await readGuide()
    const step = guide.step?.id
    if (['duration', 'office-times', 'fee'].includes(step)) break
    if (!step || !Object.hasOwn(answers, step)) throw new Error(`Unknown practice-area guide step: ${step ?? guide.to ?? 'missing'}`)
    if (visited.has(step)) throw new Error(`Practice-area guide did not advance from ${step}`)
    visited.add(step)
    const response = await fetch(setupPath, {
      method: 'POST', headers: { ...headers, origin: new URL(BASE_URL).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'next', step, values: answers[step], ...(guide.revision ? { revision: guide.revision } : {}) }),
    })
    if (response.status !== 200) throw new Error(`Practice-area ${step} returned ${response.status}`)
  }
  for (const step of ['name', 'attorney', 'duration']) {
    const guide = await readGuide(step)
    if (guide.step?.id !== step) throw new Error(`The saved practice-area guide did not expose ${step}`)
    console.log(`Verified ${BASE_URL}/dashboard/cedar-legal-demo/first-practice-area/${setup.id}?step=${step}: unpublished practice-area ${step} step`)
  }
  // Save & exit as the screen sends it: with the revision the guide was read at.
  const { revision } = await readGuide('duration')
  const exitResponse = await fetch(setupPath, {
    method: 'POST', headers: { ...headers, origin: new URL(BASE_URL).origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'exit', step: 'duration', values: {}, revision }),
  })
  if (exitResponse.status !== 200 || (await exitResponse.json()).to !== '/dashboard/cedar-legal-demo') {
    throw new Error('The incomplete practice-area guide did not return to Today')
  }
  if ((await readGuide('duration')).step?.id !== 'duration') throw new Error('The incomplete practice-area duration could not be resumed')
  console.log(`Verified ${BASE_URL}/dashboard/cedar-legal-demo/first-practice-area/${setup.id}?step=duration: incomplete guide and Save & exit return to Today`)

  await saveLegalStaff(headers, CEDAR_ORG_ID)
}

/**
 * The existing App Store review account holds Cedar's legal staff role (`member`), so the team list and role editor show a held role.
 * It is invited once and accepts as itself; a run that finds it a member, or its invitation open, goes on from there.
 */
async function saveLegalStaff(headers, organizationId) {
  const email = process.env.APP_REVIEW_EMAIL
  const password = process.env.APP_REVIEW_PASSWORD
  if (!email || !password) throw new Error('Set APP_REVIEW_EMAIL and APP_REVIEW_PASSWORD to the existing App Store review account')
  const origin = new URL(BASE_URL).origin
  const api = async (method, path, cookie, body) => {
    const response = await fetch(`${BASE_URL}${path}`, { method, headers: { ...cookie, origin, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
    if (response.status !== 200) throw new Error(`${method} ${path} returned ${response.status}: ${(await response.text()).slice(0, 400)}`)
    return response
  }
  const staff = async () => (await (await api('GET', '/api/dashboard/team/members?org=cedar-legal-demo', headers)).json()).members.find(member => member.email === email)
  if (!(await staff())) {
    const invitations = await (await api('GET', `/api/auth/organization/list-invitations?organizationId=${organizationId}`, headers)).json()
    const open = invitations.find(invitation => invitation.email === email && invitation.status === 'pending')
      ?? await (await api('POST', '/api/auth/organization/invite-member', headers, { organizationId, email, role: 'member' })).json()
    const signIn = await api('POST', '/api/auth/sign-in/email', {}, { email, password, rememberMe: false })
    const cookie = { cookie: signIn.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') }
    await api('POST', '/api/auth/organization/accept-invitation', cookie, { invitationId: open.id })
  }
  const member = await staff()
  if (member?.role !== 'member') throw new Error(`The review account holds ${member?.role ?? 'no'} role at Cedar, not legal staff`)
  const roleQuery = new URLSearchParams({ org: 'cedar-legal-demo', document: 'true', view: 'team', leaf: 'role', member_id: member.member_id })
  const role = await (await api('GET', `/api/dashboard/catalog?${roleQuery}`, headers)).json()
  const field = role.fields?.find(candidate => candidate.key === 'role')
  const held = field?.choices?.find(choice => field.values?.includes(choice.value))
  if (held?.label !== 'Legal staff') throw new Error('The Cedar role editor did not show the held Legal staff role chosen')
  console.log(`Verified ${BASE_URL}/dashboard/cedar-legal-demo/team/${member.member_id}/role: ${member.name} holds Legal staff`)
}

run(main)
