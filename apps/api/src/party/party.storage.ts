import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type StoredObject = {
  size: number;
  read: (range?: string) => Promise<Readable>;
};

export type PartyAsset = { path: string; type: string; object?: StoredObject };

export function mediaObjectKey(directory: string, path: string) {
  const name = relative(directory, path);
  if (!name || isAbsolute(name) || name.split(sep).includes('..'))
    throw new Error('Invalid media storage path.');
  return `media/${name.split(sep).join('/')}`;
}

function missingFile(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function missingObject(error: unknown) {
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
}

function unavailable() {
  return new ServiceUnavailableException('Media storage is temporarily unavailable.');
}

type StorageConfig = { client: S3Client; bucket: string };

export class PartyObjectStorage {
  private readonly config?: StorageConfig;

  constructor(
    private readonly directory: string,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    const endpoint = env.PARTY_S3_ENDPOINT;
    if (!endpoint) return;
    const accessKeyId = env.PARTY_S3_ACCESS_KEY;
    const secretAccessKey = env.PARTY_S3_SECRET_KEY;
    const bucket = env.PARTY_S3_BUCKET;
    if (!accessKeyId || !secretAccessKey || !bucket)
      throw new Error('Incomplete party object storage configuration.');
    this.config = {
      bucket,
      client: new S3Client({
        endpoint,
        region: env.PARTY_S3_REGION ?? 'us-east-1',
        forcePathStyle: true,
        credentials: { accessKeyId, secretAccessKey },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        maxAttempts: 3,
      }),
    };
  }

  get enabled() {
    return !!this.config;
  }

  // Probe the actual configured bucket with application credentials, and check
  // the local staging directory even when S3 is enabled. No writes to the bucket.
  async healthy(): Promise<boolean> {
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await access(this.directory, constants.R_OK | constants.W_OK);
      if (this.config)
        await this.config.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }), {
          abortSignal: AbortSignal.timeout(2000),
        });
      return true;
    } catch {
      return false;
    }
  }

  key(path: string) {
    return mediaObjectKey(this.directory, path);
  }

  async publish(path: string, type: string, source = path) {
    const config = this.config;
    if (!config) return;
    try {
      const info = await stat(source);
      if (!info.isFile() || info.size === 0) throw new Error('Invalid media file.');
      const upload = new Upload({
        client: config.client,
        params: {
          Bucket: config.bucket,
          Key: this.key(path),
          Body: createReadStream(source),
          ContentType: type,
          ContentLength: info.size,
        },
        queueSize: 2,
        partSize: 8 * 1024 * 1024,
        leavePartsOnError: false,
      });
      await upload.done();
    } catch (error) {
      if (missingFile(error)) throw new NotFoundException('Media file is unavailable.');
      throw unavailable();
    }
  }

  private async size(path: string) {
    const config = this.config;
    if (!config) return undefined;
    try {
      const head = await config.client.send(
        new HeadObjectCommand({ Bucket: config.bucket, Key: this.key(path) }),
      );
      if (head.ContentLength === undefined) throw unavailable();
      return head.ContentLength;
    } catch (error) {
      if (missingObject(error)) return undefined;
      throw unavailable();
    }
  }

  private async read(path: string, range?: string) {
    const config = this.config;
    if (!config) throw unavailable();
    try {
      const result = await config.client.send(
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: this.key(path),
          ...(range ? { Range: range } : {}),
        }),
      );
      if (!(result.Body instanceof Readable)) throw unavailable();
      return result.Body;
    } catch (error) {
      if (missingObject(error)) throw new NotFoundException('Media file is unavailable.');
      throw unavailable();
    }
  }

  // Only legacy migration needs an asset lock; normal HEAD/GET never locks a room.
  async asset(
    path: string,
    type: string,
    migrate?: (publish: () => Promise<void>) => Promise<void>,
  ): Promise<PartyAsset> {
    if (!this.config) return { path, type };
    let size = await this.size(path);
    if (size === undefined) {
      const publish = async () => {
        if ((await this.size(path)) === undefined) await this.publish(path, type);
      };
      if (migrate) await migrate(publish);
      else await publish();
      size = await this.size(path);
    }
    if (size === undefined) throw unavailable();
    return { path, type, object: { size, read: (range) => this.read(path, range) } };
  }

  // FFmpeg needs a seekable input. Use a disposable file when the original
  // has already been moved out of the local upload staging area.
  async encoderInput(path: string) {
    if (!this.config || (await this.size(path)) === undefined) {
      await stat(path);
      return { path, release: () => Promise.resolve() };
    }
    const folder = await mkdtemp(resolve(this.directory, 'input-'));
    const target = resolve(folder, 'source');
    const release = () => rm(folder, { recursive: true, force: true });
    try {
      await pipeline(await this.read(path), createWriteStream(target, { mode: 0o600 }));
      return { path: target, release };
    } catch (error) {
      await release();
      throw error;
    }
  }

  async remove(key: string, prefix: boolean) {
    const config = this.config;
    if (!config) return;
    if (!key.startsWith('media/') || key === 'media/' || key.split('/').includes('..'))
      throw new Error('Invalid object deletion key.');
    if (prefix && !key.endsWith('/')) throw new Error('Invalid deletion prefix.');
    if (!prefix) {
      await config.client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
      return;
    }
    // Always restart at the prefix after deletion; no deleted continuation
    // token can skip objects, including after interrupted cleanup.
    for (;;) {
      const page = await config.client.send(
        new ListObjectsV2Command({ Bucket: config.bucket, Prefix: key, MaxKeys: 1000 }),
      );
      const objects = (page.Contents ?? []).flatMap((item) =>
        item.Key ? [{ Key: item.Key }] : [],
      );
      if (!objects.length) return;
      const result = await config.client.send(
        new DeleteObjectsCommand({
          Bucket: config.bucket,
          Delete: { Objects: objects, Quiet: true },
        }),
      );
      if (result.Errors?.length) throw unavailable();
    }
  }

  destroy() {
    this.config?.client.destroy();
  }
}
