import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ERROR_CODES } from '../common/constants/error-codes.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { AppEnvConfig } from '../config/env.validation.js';

export const MAX_POSTER_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export type PosterExtension = 'jpg' | 'png' | 'webp';

const POSTER_KEY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

const MIME_BY_EXTENSION: Record<PosterExtension, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export interface DetectedImageType {
  ext: PosterExtension;
  contentType: string;
}

export function detectAllowedPosterType(buffer: Buffer): DetectedImageType | null {
  if (buffer.length < 12) {
    return null;
  }

  // Reject SVG/XML/HTML payloads defensively
  const prefixUtf8 = buffer.subarray(0, Math.min(buffer.length, 256)).toString('utf8').trimStart().toLowerCase();
  if (
    prefixUtf8.startsWith('<?xml') ||
    prefixUtf8.startsWith('<svg') ||
    prefixUtf8.startsWith('<!doctype') ||
    prefixUtf8.startsWith('<html')
  ) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', contentType: 'image/png' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }

  return null;
}

export function extractMultipartFile(body: Buffer, contentTypeHeader: string): Buffer {
  const boundaryMatch = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) {
    throw new AppException(
      ERROR_CODES.INVALID_POSTER_FILE,
      'Multipart upload is missing a valid boundary parameter',
      HttpStatus.BAD_REQUEST,
    );
  }
  const boundary = boundaryMatch[1] ?? boundaryMatch[2];
  const delimiter = Buffer.from(`--${boundary}`);
  const crlfcrlf = Buffer.from('\r\n\r\n');

  let pos = body.indexOf(delimiter);
  while (pos !== -1) {
    const partStart = pos + delimiter.length;
    if (body.subarray(partStart, partStart + 2).equals(Buffer.from('--'))) {
      break;
    }
    const headerStart =
      body.subarray(partStart, partStart + 2).equals(Buffer.from('\r\n'))
        ? partStart + 2
        : partStart;
    const nextBoundary = body.indexOf(delimiter, headerStart);
    if (nextBoundary === -1) {
      break;
    }
    const headerEnd = body.indexOf(crlfcrlf, headerStart);
    if (headerEnd !== -1 && headerEnd < nextBoundary) {
      const headersText = body.subarray(headerStart, headerEnd).toString('utf8');
      if (/content-disposition\s*:\s*form-data/i.test(headersText) && /filename\s*=/i.test(headersText)) {
        let dataEnd = nextBoundary;
        if (body.subarray(dataEnd - 2, dataEnd).equals(Buffer.from('\r\n'))) {
          dataEnd -= 2;
        }
        return body.subarray(headerEnd + crlfcrlf.length, dataEnd);
      }
    }
    pos = nextBoundary;
  }

  throw new AppException(
    ERROR_CODES.INVALID_POSTER_FILE,
    'Multipart upload must contain a file part',
    HttpStatus.BAD_REQUEST,
  );
}

@Injectable()
export class PosterStorageService {
  constructor(private readonly configService: ConfigService<AppEnvConfig, true>) {}

  getBaseDir(): string {
    return path.resolve(this.configService.get('EVENT_POSTERS_DIR', { infer: true }));
  }

  buildPublicPosterUrl(posterKey: string | null | undefined): string | null {
    if (!posterKey) {
      return null;
    }
    return `/api/v1/event-management/public/events/posters/${posterKey}`;
  }

  async savePoster(buffer: Buffer): Promise<{ posterKey: string; contentType: string; posterUrl: string }> {
    if (buffer.length === 0) {
      throw new AppException(
        ERROR_CODES.INVALID_POSTER_FILE,
        'Poster file is empty',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (buffer.length > MAX_POSTER_SIZE_BYTES) {
      throw new AppException(
        ERROR_CODES.PAYLOAD_TOO_LARGE,
        'Poster image must not exceed 5 MB',
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    const detected = detectAllowedPosterType(buffer);
    if (!detected) {
      throw new AppException(
        ERROR_CODES.INVALID_POSTER_FILE,
        'Poster must be a valid JPEG, PNG, or WebP image (SVG/XML is not allowed)',
        HttpStatus.BAD_REQUEST,
      );
    }

    const baseDir = this.getBaseDir();
    await fs.mkdir(baseDir, { recursive: true });

    const posterKey = `${randomUUID()}.${detected.ext}`;
    const targetPath = this.resolveSafePath(baseDir, posterKey);
    const tmpPath = `${targetPath}.tmp`;

    await fs.writeFile(tmpPath, buffer, { mode: 0o644 });
    await fs.rename(tmpPath, targetPath);

    return {
      posterKey,
      contentType: detected.contentType,
      posterUrl: this.buildPublicPosterUrl(posterKey)!,
    };
  }

  async readPoster(posterKey: string): Promise<{ buffer: Buffer; contentType: string }> {
    if (!POSTER_KEY_REGEX.test(posterKey)) {
      throw new AppException(
        ERROR_CODES.NOT_FOUND,
        'Event poster not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const baseDir = this.getBaseDir();
    const targetPath = this.resolveSafePath(baseDir, posterKey);
    const ext = posterKey.split('.').pop()?.toLowerCase() as PosterExtension;

    try {
      const buffer = await fs.readFile(targetPath);
      return {
        buffer,
        contentType: MIME_BY_EXTENSION[ext] ?? 'application/octet-stream',
      };
    } catch {
      throw new AppException(
        ERROR_CODES.NOT_FOUND,
        'Event poster not found',
        HttpStatus.NOT_FOUND,
      );
    }
  }

  async deletePoster(posterKey: string | null | undefined): Promise<void> {
    if (!posterKey || !POSTER_KEY_REGEX.test(posterKey)) {
      return;
    }
    const baseDir = this.getBaseDir();
    const targetPath = this.resolveSafePath(baseDir, posterKey);
    try {
      await fs.unlink(targetPath);
    } catch {
      // Ignore missing files during best-effort cleanup
    }
  }

  private resolveSafePath(baseDir: string, fileName: string): string {
    const resolved = path.resolve(baseDir, fileName);
    const normalizedBase = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
    if (!resolved.startsWith(normalizedBase)) {
      throw new AppException(
        ERROR_CODES.NOT_FOUND,
        'Invalid poster path',
        HttpStatus.NOT_FOUND,
      );
    }
    return resolved;
  }
}
