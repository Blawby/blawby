import { publicationInstant } from '~/server/domain/scheduled-publications'
import { jsonResponse } from "~/server/utils/api-response";
import { requireWebsiteAccess, websiteEditorOrganization } from "~/server/utils/tenant-pages-api";
import { prepareBlogPost, updateBlogPost, type PlatformBlogUpdateInput } from "~/server/utils/content/publishing";

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, "organization_id");
  const postId = getRouterParam(event, "post_id");
  const body = await readBody(event);

  if (!organizationId || Array.isArray(organizationId)) {
    return jsonResponse(
      { error: "Organization ID is required" }, { status: 400 }, );
  }

  if (!postId || Array.isArray(postId)) {
    return jsonResponse(
      { error: "Post ID is required" }, { status: 400 }, );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(
      { error: "Request body must be a valid object" }, { status: 400 }, );
  }

  const article = prepareBlogPost(postId, websiteEditorOrganization);
  const { env, db, userId, rows, organization } = await requireWebsiteAccess(event, organizationId, article.queries);

  const input = body as PlatformBlogUpdateInput
  if (input.published_at != null) input.published_at = publicationInstant(input.published_at, organization.timezone)
  const result = await updateBlogPost(db, postId, input, organizationId, userId, env, article.snapshot(rows));

  const payload = { success: true, changed: result.changed, post: result.post };
  return jsonResponse(payload);
});
import { defineHandler } from 'nitro';
import { getRouterParam, readBody  } from 'nitro/h3';
