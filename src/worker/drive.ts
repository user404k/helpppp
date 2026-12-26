import type { DriveFileItem, DriveListResponse } from '../shared/types';
import { logError, logInfo, type WorkerEnv } from './utils';
import { TIMEOUT_MS } from './resilience';

const DRIVE_ID_REGEX = /^[a-zA-Z0-9_-]{12,80}$/;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB safety limit

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'drive.google.com',
  'drive.usercontent.google.com',
  'docs.google.com',
  'www.googleapis.com',
]);

export interface ParsedDriveTarget {
  id: string;
  targetType: 'folder' | 'file';
  hintKind?: DriveFileItem['kind'];
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number.parseInt(code, 10);
      return Number.isFinite(n) && n > 0 && n < 1114111 ? String.fromCharCode(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 1114111 ? String.fromCharCode(n) : '';
    });
}

function classifyDriveItem(name: string, mimeType: string, href?: string): {
  kind: DriveFileItem['kind'];
  supported: boolean;
} {
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (name || '').toLowerCase();
  const lowerHref = (href || '').toLowerCase();

  if (lowerMime === 'application/vnd.google-apps.folder' || lowerHref.includes('/drive/folders/')) {
    return { kind: 'folder', supported: true };
  }
  if (lowerMime === 'application/vnd.google-apps.document' || lowerHref.includes('docs.google.com/document/')) {
    return { kind: 'gdoc', supported: true };
  }
  if (
    lowerMime === 'application/vnd.google-apps.presentation' ||
    lowerHref.includes('docs.google.com/presentation/')
  ) {
    return { kind: 'gslides', supported: true };
  }
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return { kind: 'pdf', supported: true };
  }
  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx')
  ) {
    return { kind: 'docx', supported: true };
  }
  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    lowerName.endsWith('.pptx')
  ) {
    return { kind: 'pptx', supported: true };
  }
  if (lowerMime === 'application/vnd.ms-powerpoint' || lowerName.endsWith('.ppt')) {
    return { kind: 'ppt', supported: true };
  }
  if (lowerMime === 'text/plain' || lowerName.endsWith('.txt') || lowerName.endsWith('.md')) {
    return { kind: 'text', supported: true };
  }
  return { kind: 'other', supported: false };
}

/** Validates and extracts a Google Drive folder or file ID from a URL (or bare ID). */
export function parseGoogleDriveTarget(rawUrl?: string, rawFolderId?: string): ParsedDriveTarget | null {
  if (rawFolderId && DRIVE_ID_REGEX.test(rawFolderId.trim())) {
    return { id: rawFolderId.trim(), targetType: 'folder' };
  }

  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  if (DRIVE_ID_REGEX.test(trimmed)) {
    return { id: trimmed, targetType: 'folder' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'drive.google.com' && host !== 'docs.google.com') {
    return null;
  }

  // Folder URL: /drive/folders/<ID> or /drive/u/0/folders/<ID>
  const folderMatch = parsed.pathname.match(/\/folders\/([a-zA-Z0-9_-]{12,80})/);
  if (folderMatch?.[1]) {
    return { id: folderMatch[1], targetType: 'folder' };
  }

  // Google Docs: /document/d/<ID>
  const docMatch = parsed.pathname.match(/\/document\/d\/([a-zA-Z0-9_-]{12,80})/);
  if (docMatch?.[1]) {
    return { id: docMatch[1], targetType: 'file', hintKind: 'gdoc' };
  }

  // Google Slides: /presentation/d/<ID>
  const slidesMatch = parsed.pathname.match(/\/presentation\/d\/([a-zA-Z0-9_-]{12,80})/);
  if (slidesMatch?.[1]) {
    return { id: slidesMatch[1], targetType: 'file', hintKind: 'gslides' };
  }

  // Standard file URL: /file/d/<ID>
  const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{12,80})/);
  if (fileMatch?.[1]) {
    return { id: fileMatch[1], targetType: 'file' };
  }

  // open?id=<ID> or uc?id=<ID> or embeddedfolderview?id=<ID>
  const idParam = parsed.searchParams.get('id');
  if (idParam && DRIVE_ID_REGEX.test(idParam)) {
    const isFolderView = parsed.pathname.includes('folder');
    return { id: idParam, targetType: isFolderView ? 'folder' : 'file' };
  }

  return null;
}

function parseEmbeddedFolderHtml(html: string): { title?: string; items: DriveFileItem[] } {
  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  const title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s*-\s*Google Drive$/i, '').trim()
    : undefined;

  const items: DriveFileItem[] = [];
  const seen = new Set<string>();

  // Split on each flip-entry block emitted by Google's embeddedfolderview
  const entryRegex =
    /<div[^>]*class="[^"]*flip-entry[^"]*"[^>]*id="entry-([a-zA-Z0-9_-]{12,80})"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*flip-entry[^"]*"[^>]*id="entry-|<\/body>|$)/gi;

  let m: RegExpExecArray | null;
  while ((m = entryRegex.exec(html)) !== null) {
    const id = m[1];
    const block = m[2] || '';
    if (!id || seen.has(id)) continue;

    const hrefMatch = block.match(/<a[^>]*href="([^"]+)"/i);
    const titleDivMatch = block.match(/class="[^"]*flip-entry-title[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const rawHref = hrefMatch?.[1] ? decodeHtmlEntities(hrefMatch[1]) : '';
    const rawName = titleDivMatch?.[1]
      ? decodeHtmlEntities(titleDivMatch[1].replace(/<[^>]+>/g, '')).trim()
      : '';
    if (!rawName) continue;

    const { kind, supported } = classifyDriveItem(rawName, '', rawHref);
    const mimeType =
      kind === 'folder'
        ? 'application/vnd.google-apps.folder'
        : kind === 'gdoc'
          ? 'application/vnd.google-apps.document'
          : kind === 'gslides'
            ? 'application/vnd.google-apps.presentation'
            : kind === 'pdf'
              ? 'application/pdf'
              : kind === 'docx'
                ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                : kind === 'pptx'
                  ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
                  : kind === 'ppt'
                    ? 'application/vnd.ms-powerpoint'
                    : kind === 'text'
                      ? 'text/plain'
                      : 'application/octet-stream';

    seen.add(id);
    items.push({
      id,
      name: rawName,
      mimeType,
      kind,
      url: rawHref || `https://drive.google.com/file/d/${id}/view`,
      supported,
    });
  }

  // Sort folders first, then alphabetically by name
  items.sort((a, b) => {
    if (a.kind === 'folder' && b.kind !== 'folder') return -1;
    if (a.kind !== 'folder' && b.kind === 'folder') return 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return { title, items };
}

async function listFolderViaApi(folderId: string, apiKey: string): Promise<DriveListResponse | null> {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const listUrl = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&pageSize=100&orderBy=folder,name&key=${encodeURIComponent(apiKey)}`;
  const metaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name&key=${encodeURIComponent(apiKey)}`;

  const [listRes, metaRes] = await Promise.all([
    fetch(listUrl, { signal: AbortSignal.timeout(TIMEOUT_MS.driveList) }),
    fetch(metaUrl, { signal: AbortSignal.timeout(TIMEOUT_MS.driveList) }).catch(() => null),
  ]);

  if (!listRes.ok) return null;

  const listJson = (await listRes.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      modifiedTime?: string;
      webViewLink?: string;
    }>;
  };
  const metaJson =
    metaRes && metaRes.ok
      ? ((await metaRes.json().catch(() => ({}))) as { name?: string })
      : {};

  const items: DriveFileItem[] = (listJson.files ?? []).map((f) => {
    const { kind, supported } = classifyDriveItem(f.name, f.mimeType, f.webViewLink);
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      kind,
      url:
        f.webViewLink ||
        (kind === 'folder'
          ? `https://drive.google.com/drive/folders/${f.id}`
          : `https://drive.google.com/file/d/${f.id}/view`),
      sizeBytes: f.size ? Number.parseInt(f.size, 10) || undefined : undefined,
      modifiedTime: f.modifiedTime,
      supported,
    };
  });

  return {
    ok: true,
    provider: 'public-api',
    targetType: 'folder',
    id: folderId,
    title: metaJson.name,
    items,
  };
}

async function listFolderViaPublicHtml(folderId: string): Promise<DriveListResponse> {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const res = await fetchAllowedGoogleUrl(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS.driveList),
  });

  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? 'That Google Drive folder was not found or is not shared publicly.'
        : `Google Drive returned HTTP ${res.status}. Make sure sharing is set to "Anyone with the link can view".`,
    );
  }

  const html = await res.text();
  if (/accounts\.google\.com\/ServiceLogin|Sign in - Google Accounts/i.test(html)) {
    throw new Error(
      'This Google Drive folder is private. Change sharing to "Anyone with the link can view" (or sign in once Google OAuth is enabled).',
    );
  }

  const { title, items } = parseEmbeddedFolderHtml(html);

  if (items.length === 0) {
    return {
      ok: true,
      provider: 'public-html',
      targetType: 'folder',
      id: folderId,
      title,
      items: [],
      warning:
        'No files found in this folder. If it is not empty, verify sharing is set to "Anyone with the link can view".',
    };
  }

  return {
    ok: true,
    provider: 'public-html',
    targetType: 'folder',
    id: folderId,
    title,
    items,
  };
}

async function probeSingleFile(target: ParsedDriveTarget, apiKey?: string): Promise<DriveListResponse> {
  if (apiKey) {
    const metaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(target.id)}?fields=id,name,mimeType,size,modifiedTime,webViewLink&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(metaUrl, { signal: AbortSignal.timeout(TIMEOUT_MS.driveList) }).catch(() => null);
    if (res?.ok) {
      const f = (await res.json()) as {
        id: string;
        name: string;
        mimeType: string;
        size?: string;
        modifiedTime?: string;
        webViewLink?: string;
      };
      const { kind, supported } = classifyDriveItem(f.name, f.mimeType, f.webViewLink);
      return {
        ok: true,
        provider: 'public-api',
        targetType: 'file',
        id: f.id,
        title: f.name,
        items: [
          {
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            kind,
            url: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
            sizeBytes: f.size ? Number.parseInt(f.size, 10) || undefined : undefined,
            modifiedTime: f.modifiedTime,
            supported,
          },
        ],
      };
    }
  }

  // Fallback without API key: inspect view page title
  const viewUrl =
    target.hintKind === 'gdoc'
      ? `https://docs.google.com/document/d/${target.id}/view`
      : target.hintKind === 'gslides'
        ? `https://docs.google.com/presentation/d/${target.id}/view`
        : `https://drive.google.com/file/d/${target.id}/view`;

  const res = await fetchAllowedGoogleUrl(viewUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS.driveList),
  }).catch(() => null);

  let name =
    target.hintKind === 'gdoc'
      ? 'Google Doc'
      : target.hintKind === 'gslides'
        ? 'Google Slides'
        : `Drive file (${target.id.slice(0, 6)})`;

  if (res?.ok) {
    const html = await res.text();
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    if (titleMatch?.[1]) {
      const cleaned = decodeHtmlEntities(titleMatch[1])
        .replace(/\s*-\s*Google\s+(?:Drive|Docs|Slides)$/i, '')
        .trim();
      if (cleaned && !/sign in/i.test(cleaned)) {
        name = cleaned;
      }
    }
  }

  const detected =
    target.hintKind && target.hintKind !== 'other'
      ? { kind: target.hintKind, supported: true }
      : classifyDriveItem(name, '', viewUrl);

  return {
    ok: true,
    provider: 'public-html',
    targetType: 'file',
    id: target.id,
    title: name,
    items: [
      {
        id: target.id,
        name,
        mimeType:
          detected.kind === 'gdoc'
            ? 'application/vnd.google-apps.document'
            : detected.kind === 'gslides'
              ? 'application/vnd.google-apps.presentation'
              : detected.kind === 'pdf'
                ? 'application/pdf'
                : detected.kind === 'docx'
                  ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                  : detected.kind === 'pptx'
                    ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
                    : detected.kind === 'ppt'
                      ? 'application/vnd.ms-powerpoint'
                      : 'application/octet-stream',
        kind: detected.kind,
        url: viewUrl,
        supported: detected.supported || target.targetType === 'file',
      },
    ],
  };
}

/** Lists a public Google Drive folder (or probes a single shared file URL). */
export async function listGoogleDriveTarget(
  env: WorkerEnv,
  rawUrl?: string,
  rawFolderId?: string,
): Promise<DriveListResponse> {
  const target = parseGoogleDriveTarget(rawUrl, rawFolderId);
  if (!target) {
    throw new Error('Paste a valid Google Drive folder or file link (drive.google.com or docs.google.com).');
  }

  if (target.targetType === 'file') {
    return probeSingleFile(target, env.GOOGLE_DRIVE_API_KEY);
  }

  if (env.GOOGLE_DRIVE_API_KEY) {
    try {
      const apiResult = await listFolderViaApi(target.id, env.GOOGLE_DRIVE_API_KEY);
      if (apiResult) {
        logInfo('drive_list_ok', { provider: 'public-api', count: apiResult.items.length });
        return apiResult;
      }
    } catch (err) {
      logError('drive_api_list_fallback', err);
    }
  }

  const htmlResult = await listFolderViaPublicHtml(target.id);
  logInfo('drive_list_ok', { provider: 'public-html', count: htmlResult.items.length });
  return htmlResult;
}

function ensureExtension(name: string, ext: string): string {
  const trimmed = name.trim() || 'drive-file';
  return trimmed.toLowerCase().endsWith(ext) ? trimmed : `${trimmed}${ext}`;
}

function resolveFileNameFromHeaders(res: Response, fallback: string): string {
  const cd = res.headers.get('content-disposition') || '';
  const utfMatch = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim());
    } catch {
      // ignore
    }
  }
  const plainMatch = cd.match(/filename="([^"]+)"/i) || cd.match(/filename=([^;]+)/i);
  if (plainMatch?.[1]) {
    return plainMatch[1].trim().replace(/^["']|["']$/g, '');
  }
  return fallback;
}

function checkAllowedGoogleHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && (ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase()) || u.hostname.toLowerCase().endsWith('.googleusercontent.com'));
  } catch {
    return false;
  }
}

/** Fetches a Google URL while validating every redirect hop against ALLOWED_DOWNLOAD_HOSTS. */
async function fetchAllowedGoogleUrl(
  startUrl: string,
  init: Omit<RequestInit, 'redirect'>,
  maxRedirects = 5,
): Promise<Response> {
  let current = startUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!checkAllowedGoogleHost(current)) {
      throw new Error('Blocked redirect to non-Google host.');
    }
    const res = await fetch(current, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects from Google Drive.');
}

/** Downloads a public Google Drive file or auto-exports Google Docs (.docx) / Slides (.pptx). */
export async function downloadGoogleDriveFile(
  env: WorkerEnv,
  input: { id: string; name?: string; mimeType?: string; kind?: DriveFileItem['kind'] },
): Promise<{ bytes: ArrayBuffer; fileName: string; contentType: string }> {
  const id = (input.id || '').trim();
  if (!DRIVE_ID_REGEX.test(id)) {
    throw new Error('Invalid Google Drive file ID.');
  }

  const kind = input.kind ?? 'other';
  let fileName = (input.name || 'drive-file').trim();
  let candidateUrls: string[] = [];

  if (kind === 'gdoc') {
    fileName = ensureExtension(fileName, '.docx');
    candidateUrls = [
      `https://docs.google.com/document/d/${encodeURIComponent(id)}/export?format=docx`,
    ];
  } else if (kind === 'gslides') {
    fileName = ensureExtension(fileName, '.pptx');
    candidateUrls = [
      `https://docs.google.com/presentation/d/${encodeURIComponent(id)}/export/pptx`,
    ];
  } else {
    if (env.GOOGLE_DRIVE_API_KEY) {
      candidateUrls.push(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&key=${encodeURIComponent(env.GOOGLE_DRIVE_API_KEY)}`,
      );
    }
    candidateUrls.push(
      `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}&confirm=t`,
    );
  }

  let lastError = 'Could not download file from Google Drive.';

  for (const url of candidateUrls) {
    if (!checkAllowedGoogleHost(url)) continue;
    try {
      const res = await fetchAllowedGoogleUrl(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS.driveDownload),
      });

      if (!res.ok) {
        lastError =
          res.status === 403 || res.status === 401
            ? 'This file is private. Set sharing to "Anyone with the link can view" in Google Drive.'
            : `Google Drive returned HTTP ${res.status}.`;
        continue;
      }

      const contentLength = Number.parseInt(res.headers.get('content-length') || '0', 10);
      if (contentLength > MAX_DOWNLOAD_BYTES) {
        throw new Error('This file is over 25 MB. Download it directly and upload locally for best speed.');
      }

      const contentType = (res.headers.get('content-type') || 'application/octet-stream').toLowerCase();

      // Guard against Google returning an HTML login or interstitial page instead of file bytes
      if (contentType.includes('text/html') && kind !== 'text') {
        const html = await res.text();
        if (/ServiceLogin|Sign in - Google Accounts|request access/i.test(html)) {
          throw new Error(
            'This file is private. Set sharing to "Anyone with the link can view" in Google Drive.',
          );
        }
        // Check for large-file virus-scan confirmation link
        const confirmMatch = html.match(/href="(https:\/\/drive\.usercontent\.google\.com\/download\?[^"]+)"/i);
        if (confirmMatch?.[1]) {
          const confirmUrl = decodeHtmlEntities(confirmMatch[1]);
          if (checkAllowedGoogleHost(confirmUrl)) {
            const confirmRes = await fetchAllowedGoogleUrl(confirmUrl, {
              signal: AbortSignal.timeout(TIMEOUT_MS.driveDownload),
            });
            if (confirmRes.ok && !(confirmRes.headers.get('content-type') || '').includes('text/html')) {
              const confirmBytes = await confirmRes.arrayBuffer();
              if (confirmBytes.byteLength > MAX_DOWNLOAD_BYTES) {
                throw new Error('This file is over 25 MB. Download it locally instead.');
              }
              return {
                bytes: confirmBytes,
                fileName: resolveFileNameFromHeaders(confirmRes, fileName),
                contentType: confirmRes.headers.get('content-type') || 'application/octet-stream',
              };
            }
          }
        }
        lastError = 'Google Drive returned a preview page instead of the file. Verify "Anyone with the link can view" is enabled.';
        continue;
      }

      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
        throw new Error('This file is over 25 MB. Download it directly and upload locally.');
      }
      if (bytes.byteLength === 0) {
        lastError = 'Downloaded file was empty.';
        continue;
      }

      const resolvedName = resolveFileNameFromHeaders(res, fileName);
      logInfo('drive_download_ok', { kind, bytes: bytes.byteLength });
      return {
        bytes,
        fileName: resolvedName,
        contentType:
          kind === 'gdoc'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : kind === 'gslides'
              ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
              : res.headers.get('content-type') || input.mimeType || 'application/octet-stream',
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
      if (/private|25 MB/i.test(lastError)) {
        throw err instanceof Error ? err : new Error(lastError);
      }
    }
  }

  throw new Error(lastError);
}
