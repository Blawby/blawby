import { HTTPError } from 'nitro'
import type { McpToolDefinition } from './shared'
import { fileInput, mediaAssetObject, mediaPlacementSlotInputSchema, pageInfoObject, paginationInputSchema, resolvedMediaAssetObject, organizationTool, workspaceContextObject } from './shared'
import { EDITABLE_MEDIA_PLACEMENT_OWNERS, WRITABLE_MEDIA_CATEGORIES,
  attachMediaPlacement,
  parseMediaPlacementKey,
  parseMediaPlacementMoves,
  removeMediaPlacement,
  reorderMediaPlacements,
  setSingleMediaPlacement } from '~/server/utils/media-placement'
import { LOGO_SHAPES, parseLogoPresentation } from '~/shared/media-placement-contract'
import { isSingleMediaPlacement, deleteMediaAsset, listMediaAssets, updateMediaAssetMetadata  } from '~/server/utils/media-asset-manager'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import type { McpExecutorContext } from './execution'
import { assertCloudflareImagesConfigured } from '~/server/utils/cloudflare-images'
import { MAX_POSTER_BYTES } from '~/server/utils/media-mime'
import { getMediaUploadReplay, uploadResolvedMediaToAssetStore } from '~/server/utils/media-upload'
import { storePrivateHomePhoto } from '~/server/domain/home-checklists'
import { MCP_ERROR, mcpProtocolError } from '~/server/utils/mcp-protocol'
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import { mcpPageInfo, mcpPageWindow } from '~/server/utils/mcp-pagination'
import {
  NOT_HANDLED,
  mutationContextPayload,
  optionalString,
  requiredString,
  resolveUserUploadedMediaFile,
  toolFileReference,
} from './execution'

function mediaPlacementInputSchema(single?: boolean) {
  return {
    type: 'object',
    oneOf: EDITABLE_MEDIA_PLACEMENT_OWNERS.flatMap(ownerType => {
      const slot = mediaPlacementSlotInputSchema(ownerType, { single })
      return slot ? [{
        type: 'object',
        additionalProperties: false,
        properties: {
          owner_type: { type: 'string', enum: [ownerType] },
          owner_id: { type: 'string' },
          slot,
        },
        required: ['owner_type', 'owner_id', 'slot'],
      }] : []
    }),
  }
}

const mediaPlacementObject = mediaPlacementInputSchema()
const singleMediaPlacementObject = mediaPlacementInputSchema(true)
const orderedMediaPlacementObject = mediaPlacementInputSchema(false)
const libraryAssetObject = {
  ...mediaAssetObject,
  properties: {
    ...mediaAssetObject.properties,
    mime_type: { type: ['string', 'null'] },
    file_size: { type: ['integer', 'null'], description: 'Stored file size in bytes.' },
    width: { type: ['number', 'null'] },
    height: { type: ['number', 'null'] },
    duration: { type: ['number', 'null'], description: 'Video duration in seconds.' },
    updated_at: { type: 'string' },
  },
  required: [...Object.keys(mediaAssetObject.properties), 'mime_type', 'file_size', 'width', 'height', 'duration', 'updated_at'],
  additionalProperties: false,
}

const mediaMutationOutputSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    entity: { type: 'string' },
    id: { type: 'string' },
    placement: mediaPlacementObject,
    asset_ids: { type: 'array', items: { type: 'string' } },
    media: { type: 'array', items: resolvedMediaAssetObject },
    cleared: { type: 'boolean' },
    context: workspaceContextObject,
  },
  required: ['ok', 'entity', 'id', 'placement', 'asset_ids', 'media', 'cleared'],
} as const

export const MEDIA_TOOLS: McpToolDefinition[] = [
  organizationTool({
      name: 'set_media',
      description: 'Set or clear (null) one cover, hero, logo or section photo; an article’s or page’s cover is also cover_asset_id on its update tool. For galleries use attach_media. Not sent to Airbnb.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: {
        placement: singleMediaPlacementObject,
        asset_id: { type: ['string', 'null'], description: 'null clears it.' },
        presentation: {
          type: 'object',
          description: 'logo and logo_dark only.',
          properties: {
            shape: { type: 'string', enum: [...LOGO_SHAPES] },
            focus: { type: 'object', properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 } }, required: ['x', 'y'], additionalProperties: false },
          },
          required: ['shape', 'focus'],
          additionalProperties: false,
        },
      },
      required: ['placement', 'asset_id'],
      outputSchema: mediaMutationOutputSchema,
    }),
  organizationTool({
      name: 'attach_media',
      description: 'Add a media asset to the end of a gallery or document list. For a cover, hero or logo use set_media. Not sent to Airbnb.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: {
        placement: orderedMediaPlacementObject,
        asset_id: { type: 'string', description: 'The single media asset id to attach.' },
      },
      required: ['placement', 'asset_id'],
      outputSchema: mediaMutationOutputSchema,
    }),
  organizationTool({
      name: 'remove_media',
      description: 'Take a media asset out of a gallery or document list. Not sent to Airbnb.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: {
        placement: orderedMediaPlacementObject,
        asset_id: { type: 'string', description: 'The single media asset id to detach.' },
      },
      required: ['placement', 'asset_id'],
      outputSchema: mediaMutationOutputSchema,
    }),
  organizationTool({
      name: 'reorder_media',
      description: 'Move a gallery item before or after another; with neither, to the end. Not sent to Airbnb.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: {
        placement: orderedMediaPlacementObject,
        moves: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              asset_id: { type: 'string' },
              before_asset_id: { type: 'string' },
              after_asset_id: { type: 'string' },
            },
            required: ['asset_id'],
            not: { required: ['before_asset_id', 'after_asset_id'] },
          },
          description: 'Applied in order.',
        },
      },
      required: ['placement', 'moves'],
      outputSchema: mediaMutationOutputSchema,
    }),
  organizationTool({
      name: 'list_media_assets',
      description: 'List the media library with asset IDs. Save a file from the conversation with save_media_attachment.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: { kind: { type: 'string', enum: ['image', 'video', 'file'], description: 'Filter by asset type.' }, ...paginationInputSchema },
      outputSchema: {
        type: 'object',
        properties: { assets: { type: 'array', items: libraryAssetObject }, page_info: pageInfoObject },
        required: ['assets', 'page_info'],
      },
    }),
  organizationTool({
      name: 'save_media_attachment',
      description: 'Save an image, video with poster, PDF or Markdown file, and optionally place it. A PDF in a product’s agreement slot is what guests sign when booking. checklist_product_id stores a private turnover reference photo instead.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: {
        file: fileInput,
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
        placement: mediaPlacementObject,
        checklist_product_id: { type: 'string', minLength: 1, description: 'Makes it a private checklist photo for this home.' },
        check_in_product_id: { type: 'string', minLength: 1, description: 'Makes it a private check-in photo for this home; then name it in update_stay_arrival_guide.' },
        poster_file: { ...fileInput, description: 'Videos only, required.' },
        category: { type: 'string', enum: [...WRITABLE_MEDIA_CATEGORIES], description: 'Library subject; places it nowhere.' },
        description: { type: 'string', description: 'Alt text.' },
      },
      required: ['file', 'idempotency_key'],
      fileParams: ['file', 'poster_file'],
      outputSchema: {
        type: 'object',
        properties: {
          asset_id: { type: 'string' },
          public_url: { type: ['string', 'null'], description: 'Null for a private reference photo, which has no public URL.' },
          url: { type: 'string', description: 'The link to show it by; a private photo’s link expires.' },
          status: { type: 'string', enum: ['active'] },
          thumbnail_url: { type: ['string', 'null'] },
          kind: { type: 'string', enum: ['image', 'video', 'file'] },
          placement: { anyOf: [mediaPlacementObject, { type: 'null' }] },
        },
        required: ['asset_id', 'status', 'public_url', 'kind'],
      },
    }),
  organizationTool({
      name: 'update_media_asset',
      description: 'Change a media asset’s alt text or library category.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: {
        asset_id: { type: 'string' },
        alt_text: { type: ['string', 'null'], description: 'Omit to retain; null clears the alt text.' },
        category: { type: 'string', enum: [...WRITABLE_MEDIA_CATEGORIES] },
        anyOf: [{ required: ['alt_text'] }, { required: ['category'] }],
      },
      required: ['asset_id'],
      outputSchema: {
        type: 'object',
        properties: { updated: { type: 'boolean' } },
        required: ['updated'],
      },
    }),
  organizationTool({
      name: 'delete_media_asset',
      description: 'Delete a media file and take it off every page that shows it.',
      domain: 'media',
      minimumRole: 'admin',
      inputSchema: { asset_id: { type: 'string' } },
      required: ['asset_id'],
      outputSchema: {
        type: 'object',
        properties: { deleted: { type: 'boolean' } },
        required: ['deleted'],
      },
    }),
]

function parsePresentationArg(value: unknown) {
  try {
    return parseLogoPresentation(value)
  } catch (error) {
    throw mcpProtocolError(MCP_ERROR.invalidParams, (error as Error).message)
  }
}

export async function handleMediaTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  switch (toolName) {
    case "set_media": {
      const placement = parseMediaPlacementKey(args.placement);
      if (args.asset_id !== null && (typeof args.asset_id !== 'string' || !args.asset_id.trim())) {
        throw mcpProtocolError(MCP_ERROR.invalidParams, "asset_id must be a non-empty string or null.");
      }
      const result = await setSingleMediaPlacement(organization.db, {
        env: organization.env,
        organizationId: organization.organizationId,
        principal: memberAccessPrincipal(organization.membership, { env: organization.env }),
        placement,
        assetId: typeof args.asset_id === 'string' ? args.asset_id.trim() : null,
        presentation: args.presentation === undefined ? undefined : parsePresentationArg(args.presentation),
      });
      return renderStructuredResponse(
        {
          ok: true,
          ...result,
          context: await mutationContextPayload(organization),
        },
        result.cleared ? "Cleared media placement." : "Updated media placement.",
      );
    }
    case "attach_media": {
      const placement = parseMediaPlacementKey(args.placement);
      const assetId = requiredString(args, "asset_id");
      const result = await attachMediaPlacement(organization.db, {
        env: organization.env,
        organizationId: organization.organizationId,
        principal: memberAccessPrincipal(organization.membership, { env: organization.env }),
        placement,
        assetId,
      });
      return renderStructuredResponse(
        { ok: true, ...result, context: await mutationContextPayload(organization) },
        "Attached media.",
      );
    }
    case "remove_media": {
      const placement = parseMediaPlacementKey(args.placement);
      const assetId = requiredString(args, "asset_id");
      const result = await removeMediaPlacement(organization.db, {
        env: organization.env,
        organizationId: organization.organizationId,
        principal: memberAccessPrincipal(organization.membership, { env: organization.env }),
        placement,
        assetId,
      });
      return renderStructuredResponse(
        { ok: true, ...result, context: await mutationContextPayload(organization) },
        "Removed media.",
      );
    }
    case "reorder_media": {
      const placement = parseMediaPlacementKey(args.placement);
      const moves = parseMediaPlacementMoves(args.moves);
      const result = await reorderMediaPlacements(organization.db, {
        env: organization.env,
        organizationId: organization.organizationId,
        principal: memberAccessPrincipal(organization.membership, { env: organization.env }),
        placement,
        moves,
      });
      return renderStructuredResponse(
        { ok: true, ...result, context: await mutationContextPayload(organization) },
        "Reordered media.",
      );
    }
    case "list_media_assets": {
      const kind = optionalString(args, "kind") ?? undefined;
      const resource = { resource: `media-assets:${organization.organizationId}:${kind ?? ''}` };
      const window = mcpPageWindow(args, resource);
      const assets = await listMediaAssets(organization.db, organization.organizationId, {
          kind,
          limit: window.limit + 1,
          offset: window.offset,
        });
      const page = assets.slice(0, window.limit);
      return {
        assets: page.map(asset => ({
          asset_id: asset.id,
          kind: asset.kind,
          provider: asset.provider,
          source: asset.source,
          public_url: asset.public_url,
          thumbnail_url: asset.thumbnail_url,
          mime_type: asset.mime_type,
          file_name: asset.file_name,
          file_size: asset.file_size,
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
          alt_text: asset.alt_text,
          category: asset.category,
          status: asset.status,
          created_at: asset.created_at,
          updated_at: asset.updated_at,
        })),
        page_info: mcpPageInfo(window, page.length, assets.length > window.limit, resource),
      };
    }
    case "save_media_attachment": {
      const description = optionalString(args, "description") ?? null;
      const category = optionalString(args, "category") ?? null;
      const fileReferenceValue = args.file;
      const fileReference = toolFileReference(fileReferenceValue, "file");
      const posterReference = args.poster_file !== undefined
        ? toolFileReference(args.poster_file, "poster_file")
        : null;

      const identity = { organizationId: organization.organizationId, idempotencyKey: requiredString(args, 'idempotency_key'), sourceFileId: fileReference.file_id, posterSourceFileId: posterReference?.file_id, category: category as import('~/server/utils/media-asset-manager').MediaAsset['category'] | null, altText: description ?? fileReference.file_name ?? fileReference.file_id }
      const checklistProductId = optionalString(args, 'checklist_product_id')
      const checkInProductId = optionalString(args, 'check_in_product_id')
      if (checklistProductId && checkInProductId) throw mcpProtocolError(MCP_ERROR.invalidParams, 'Pass checklist_product_id or check_in_product_id, not both.')
      const privateProductId = checklistProductId ?? checkInProductId
      if (privateProductId) {
        const photo = checklistProductId ? 'A checklist reference photo' : 'A check-in photo'
        if (args.placement !== undefined) throw mcpProtocolError(MCP_ERROR.invalidParams, `Pass placement or ${checklistProductId ? 'checklist_product_id' : 'check_in_product_id'}, not both.`)
        if (posterReference) throw mcpProtocolError(MCP_ERROR.invalidParams, `${photo} cannot have a video poster.`)
        const reference = await storePrivateHomePhoto(organization.db, organization.env, { ...identity, purpose: checklistProductId ? 'checklist' : 'check_in', userId: organization.userId, productId: privateProductId,
          file: async () => {
            const resolved = await resolveUserUploadedMediaFile(fileReference)
            if (resolved.kind !== 'image') throw mcpProtocolError(MCP_ERROR.invalidParams, `${photo} must be an image.`)
            return resolved
          } })
        return { asset_id: reference.asset_id, status: 'active', public_url: null, url: reference.url, thumbnail_url: reference.thumbnail_url, kind: 'image', placement: null, context: await mutationContextPayload(organization) }
      }
      const saved = await getMediaUploadReplay(organization.db, identity)
      const place = async (uploaded: import('~/server/utils/media-upload').UploadResolvedMediaResult) => {
        const placement = args.placement === undefined ? null : parseMediaPlacementKey(args.placement)
        if (placement) {
          const input = { env: organization.env, organizationId: organization.organizationId, principal: memberAccessPrincipal(organization.membership, { env: organization.env }), placement, assetId: uploaded.assetId }
          if (isSingleMediaPlacement(placement)) await setSingleMediaPlacement(organization.db, input)
          else await attachMediaPlacement(organization.db, input)
        }
        if (!uploaded.publicUrl) throw new Error(`Library upload ${uploaded.assetId} has no public URL`)
        return { asset_id: uploaded.assetId, status: 'active', public_url: uploaded.publicUrl, url: uploaded.publicUrl, thumbnail_url: uploaded.thumbnailUrl, kind: uploaded.kind, placement, context: await mutationContextPayload(organization) }
      }
      if (saved) return place(saved)
      const resolved = await resolveUserUploadedMediaFile(fileReference);
      if (posterReference && resolved.kind !== "video") {
        throw mcpProtocolError(
          MCP_ERROR.invalidParams,
          "poster_file is only valid when file is a video.",
        );
      }
      if (resolved.kind === "video" && !posterReference) {
        throw mcpProtocolError(
          MCP_ERROR.invalidParams,
          "Video uploads require poster_file so every video has a thumbnail.",
        );
      }

      let poster: { buffer: Uint8Array<ArrayBuffer>; contentType: string; filename: string } | undefined;
      if (resolved.kind === "video" && posterReference) {
        assertCloudflareImagesConfigured(organization.env)
        const posterResolved = await resolveUserUploadedMediaFile(posterReference, MAX_POSTER_BYTES);
        if (posterResolved.kind !== "image") {
          throw mcpProtocolError(
            MCP_ERROR.invalidParams,
            "Poster must be an image.",
          );
        }
        poster = posterResolved;
      }

      const uploadInput = {
        ...identity,
        db: organization.db,
        env: organization.env,
        organizationId: organization.organizationId,
        userId: organization.userId,
        buffer: resolved.buffer,
        contentType: resolved.contentType,
        filename: resolved.filename,
        source: "uploaded",
        category: identity.category,
        altText: description ?? fileReference.file_name ?? fileReference.file_id,
      } as const
      let uploaded
      if (resolved.kind === 'video') {
        if (!poster) throw new Error('Resolved video upload did not include its required thumbnail')
        uploaded = await uploadResolvedMediaToAssetStore({
          ...uploadInput,
          kind: 'video',
          provider: 'cloudflare_r2',
          poster,
        })
      } else if (resolved.kind === 'image') {
        uploaded = await uploadResolvedMediaToAssetStore({
          ...uploadInput,
          kind: 'image',
        })
      } else {
        uploaded = await uploadResolvedMediaToAssetStore({
          ...uploadInput,
          kind: 'file',
          provider: 'cloudflare_r2',
        })
      }

      return place(uploaded)
    }
    case "update_media_asset": {
      if (!Object.hasOwn(args, 'alt_text') && !Object.hasOwn(args, 'category')) {
        throw new HTTPError({ statusCode: 400, statusMessage: 'Provide alt_text or category' });
      }
      const assetId = requiredString(args, "asset_id");
      const updated = await updateMediaAssetMetadata(
        organization.db,
        assetId,
        organization.organizationId,
        {
          ...(Object.hasOwn(args, 'alt_text') ? { alt_text: args.alt_text as string | null } : {}),
          ...(Object.hasOwn(args, 'category') ? { category: args.category as typeof WRITABLE_MEDIA_CATEGORIES[number] } : {}),
        },
      );
      if (!updated) {
        throw new HTTPError({
          statusCode: 404,
          statusMessage: `Media asset '${assetId}' not found in this organization. Call list_media_assets to inspect valid assets.`,
          data: { code: 'MEDIA_ASSET_NOT_FOUND', asset_id: assetId, hint: 'Call list_media_assets to inspect valid assets.' },
        });
      }
      return {
        updated,
        context: await mutationContextPayload(organization),
      };
    }
    case "delete_media_asset": {
      const context = await mutationContextPayload(organization);
      await deleteMediaAsset(
        organization.db,
        organization.env,
        requiredString(args, "asset_id"),
        organization.organizationId,
        organization.userId,
      );
      return { deleted: true, context };
    }
    default:
      return NOT_HANDLED
  }
}
