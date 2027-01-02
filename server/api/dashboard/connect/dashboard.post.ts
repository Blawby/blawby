import {defineHandler,HTTPError} from 'nitro'
import {readBody} from 'nitro/h3'
import {getDashboardContext} from '~/server/utils/dashboard-context'
import {authorizePayments} from '~/server/domain/payments'
import {getStripeConnectedAccount,paymentsStripe,servicedStripeAccount} from '~/server/utils/stripe-connect'
import {jsonResponse} from '~/server/utils/api-response'
import {applicationLocale} from '~/server/utils/localization'
import {platformText} from '~/shared/platform-locales'
import {requireFinancialBrowserOrAppRequest} from '~/server/utils/financial-browser'
export default defineHandler(async event=>{
 requireFinancialBrowserOrAppRequest(event)
 const {env,db,organization,userId}=await getDashboardContext(event,{})
 await authorizePayments({organizationId:organization.id,userId,role:organization.role},'integration')
 // An account the business took payments on before its fee method changed is asked for by its ID.
 const earlier=(await readBody(event) as {stripe_account_id?:unknown}|undefined)?.stripe_account_id
 if(earlier!==undefined&&typeof earlier!=='string')throw new HTTPError({statusCode:422,statusMessage:'stripe_account_id must be text',data:{code:'VALIDATION_ERROR',field:'stripe_account_id'}})
 const account=typeof earlier==='string'?await servicedStripeAccount(db,organization.id,earlier):await getStripeConnectedAccount(db,organization.id)
 if(!account?.stripe_account_id)throw new HTTPError({statusCode:409,statusMessage:'Set up payments before opening the Stripe Dashboard',data:{code:'CONNECT_NOT_STARTED',field:'account.stripe_account_id'}})
 const failure=platformText(applicationLocale(event),'cms.stripe_dashboard_could_not_be_opened')
 const livemode=Boolean(account.livemode)
 const stripe=paymentsStripe(env,livemode)
 try {
  const native=await stripe.v2.core.accounts.retrieve(account.stripe_account_id)
  if(native.dashboard !== (account.fee_mode === 'standard' ? 'full' : 'express') || native.livemode!==livemode)throw new HTTPError({statusCode:409,statusMessage:failure,data:{code:'CONNECT_DASHBOARD_SCOPE_INVALID',field:'account.dashboard'}})
  if (native.dashboard === 'full') return jsonResponse({ url: `https://dashboard.stripe.com/${native.id}${livemode ? '' : '/test'}/dashboard` })
  const link=await stripe.accounts.createLoginLink(account.stripe_account_id)
  if (!link.url || new URL(link.url).protocol !== 'https:') throw new HTTPError({statusCode:502,statusMessage:failure,data:{code:'CONNECT_DASHBOARD_INVALID',field:'url'}})
  return jsonResponse({url:link.url})
 } catch(error) {
  if(error instanceof HTTPError)throw error
  throw new HTTPError({statusCode:502,statusMessage:failure,data:{code:'CONNECT_DASHBOARD_FAILED',field:'url'},cause:error})
 }
})
