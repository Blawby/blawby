import { cancelScheduledPublication } from '~/server/domain/scheduled-publications'
import { isRecord } from '~/server/utils/type-guards'
import { jsonResponse } from "~/server/utils/api-response";
import { finalizeRequestMetrics } from "~/server/utils/request-metrics";
import { requireWebsiteAccess } from "~/server/utils/tenant-pages-api";
import { parseBlogLifecycleInput, resolvePlatformContentId, updateBlogLifecycle } from "~/server/utils/content/publishing";

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, "organization_id");
  const postId = getRouterParam(event, "post_id");

  if (!organizationId || Array.isArray(organizationId)) {
    return jsonResponse(
      { error: "Organization ID is required" }, { status: 400 }, );
  }

  if (!postId || Array.isArray(postId)) {
    return jsonResponse(
      { error: "Post ID is required" }, { status: 400 }, );
  }

  const { db, session, env } = await requireWebsiteAccess(event, organizationId);
  const body: unknown = await readBody(event)
  if (isRecord(body) && body.cancel === true && typeof body.updated_at === 'string') {
    const id = await resolvePlatformContentId(db, postId, organizationId)
    return jsonResponse(await cancelScheduledPublication(env, organizationId, id, body.updated_at, 'article'))
  }
  const input = parseBlogLifecycleInput(body);
  const lifecycle = await updateBlogLifecycle(db, postId, input, organizationId, session.user.id);

  return jsonResponse(finalizeRequestMetrics(event, "editor-blog-publish", { success: true, lifecycle }));
});
import { defineHandler } from 'nitro';
import { getRouterParam, readBody  } from 'nitro/h3';
