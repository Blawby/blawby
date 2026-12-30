import { jsonResponse } from "~/server/utils/api-response";
import { requireWebsiteAccess } from "~/server/utils/tenant-pages-api";
import { createBlogPost, type PlatformBlogCreateInput } from "~/server/utils/content/publishing";
import { finalizeRequestMetrics } from "~/server/utils/request-metrics";

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, "organization_id");
  const body = await readBody(event);

  if (!organizationId || Array.isArray(organizationId)) {
    return jsonResponse(
      { error: "Organization ID is required" }, { status: 400 }, );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(
      { error: "Request body must be a valid object" }, { status: 400 }, );
  }

  const { env, db, session } = await requireWebsiteAccess(event, organizationId);

  const result = await createBlogPost(db, session.user.id, body as PlatformBlogCreateInput, {
    organization_id: organizationId, }, env);

  return jsonResponse(finalizeRequestMetrics(event, 'editor-blog-post-create', result));
});
import { defineHandler } from 'nitro';
import { getRouterParam, readBody  } from 'nitro/h3';
