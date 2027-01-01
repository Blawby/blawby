import {executeBatch,queryFirst,type DbClient} from '~/server/db'
import type { Payment } from './index'

export async function retainedWithoutTenant(db: DbClient, payment: Payment) {
 return Boolean(await queryFirst(db, `SELECT 1 FROM payment_servicing_tenants WHERE organization_id=? AND stripe_account_id=? AND livemode=?
   AND NOT EXISTS (SELECT 1 FROM organization WHERE id=?)`, [payment.organization_id,payment.stripe_account_id,payment.livemode,payment.organization_id]))
}

/** Called only by the existing authorized tenant deletion orchestration. */
export async function retainPaymentsForTenantDeletion(db:DbClient,organizationId:string) {
 if(await queryFirst(db,`SELECT 1 FROM payment_servicing_tenants retained JOIN (SELECT organization_id,stripe_account_id,livemode FROM payments WHERE organization_id=? UNION SELECT organization_id,stripe_account_id,livemode FROM stripe_connected_accounts WHERE organization_id=? AND stripe_account_id IS NOT NULL) owned ON owned.stripe_account_id=retained.stripe_account_id AND owned.livemode=retained.livemode WHERE retained.organization_id<>owned.organization_id LIMIT 1`,[organizationId,organizationId]))throw new Error('Stripe connected account has conflicting Payments servicing ownership')
 const now=new Date().toISOString()
 await executeBatch(db,[
  {query:`INSERT INTO payment_servicing_tenants(organization_id,stripe_account_id,livemode,fee_mode,retained_at) SELECT organization_id,stripe_account_id,livemode,fee_mode,? FROM (SELECT organization_id,stripe_account_id,livemode,COALESCE(json_extract(price_snapshot_json,'$.fee_mode'),'separate') AS fee_mode FROM payments WHERE organization_id=? UNION SELECT organization_id,stripe_account_id,livemode,fee_mode FROM stripe_connected_accounts WHERE organization_id=? AND stripe_account_id IS NOT NULL) WHERE 1 ON CONFLICT(stripe_account_id,livemode) DO UPDATE SET organization_id=CASE WHEN payment_servicing_tenants.organization_id=excluded.organization_id AND payment_servicing_tenants.fee_mode=excluded.fee_mode THEN payment_servicing_tenants.organization_id END`,params:[now,organizationId,organizationId]},
  {query:"UPDATE payment_checkout_holds SET status='released' WHERE organization_id=? AND status='active'",params:[organizationId]},
 ],{operation:'Retain minimum Payments servicing links before tenant deletion'})
}
