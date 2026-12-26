/**
 * `GET …/content/assets/:assetId/versions/:version/picture`: a texture as a
 * picture the browser itself decodes, texel for texel. A PNG, JPEG or WebP is
 * its file; a KTX2 (which only a graphics card's loader reads) is transcoded
 * to a PNG in the texture worker, so it shows what the game draws with the
 * marks its compression left. The sprite sheet editor cuts its pages from it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { CONTENT_ASSET_BYTES_CACHE, parseAssetByteParams, sessionError, type SessionError } from '@thirdlight/protocol';
import type { CommandError, WorkspaceService } from '@thirdlight/workspace';

import { sourceFormat } from './image-decode';
import { projectEncoder, type TextureEncoder } from './texture-encode';

export interface TexturePictureRouteDeps {
  readonly service: WorkspaceService;
  readonly textureEncoder: TextureEncoder | undefined;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
  readonly toSession: (e: CommandError) => SessionError;
}

export async function texturePictureRoute(d: TexturePictureRouteDeps, req: IncomingMessage, res: ServerResponse, projectIdRaw: string, rawAssetId: string, rawVersion: string): Promise<void> {
  const auth = d.requireAuth(req, projectIdRaw, false);
  if (auth !== null) return d.sendError(res, auth);
  const parsed = parseAssetByteParams(projectIdRaw, rawAssetId, rawVersion);
  if (!parsed.ok) return d.sendError(res, parsed.error);
  const { projectId, assetId, version } = parsed.params;
  const read = d.service.readBlob(projectId, { assetId, version });
  if (!read.ok) return d.sendError(res, d.toSession(read.error));
  const format = sourceFormat(read.bytes);
  if (format === null) return d.sendError(res, sessionError('field_value', 'validation', `asset "${assetId}" is not an image`));
  const picture = format === 'ktx2' ? ((await projectEncoder(d.textureEncoder, projectId)?.thumbnail(read.bytes, Infinity).catch(() => null)) ?? null) : read.bytes;
  if (picture === null) return d.sendError(res, sessionError('conversion_failed', 'validation', `the image "${assetId}" could not be decoded`));
  res.setHeader('content-type', `image/${format === 'ktx2' ? 'png' : format}`);
  res.setHeader('content-length', String(picture.byteLength));
  res.setHeader('etag', `"${read.digest}-picture"`);
  res.setHeader('cache-control', CONTENT_ASSET_BYTES_CACHE);
  res.statusCode = 200;
  res.end(picture);
}
