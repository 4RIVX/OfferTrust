import type { Bucket } from '@google-cloud/storage';
import { describe, expect, it, vi } from 'vitest';
import {
  GcsPrivateStorageAdapter,
  StorageUnavailableError,
  validateStorageKey,
} from '../server/storage.ts';

function makeAdapter() {
  const file = {
    save: vi.fn().mockResolvedValue(undefined),
    exists: vi.fn().mockResolvedValue([true]),
    download: vi.fn().mockResolvedValue([Buffer.from('private pdf bytes')]),
  };
  const bucket = {
    file: vi.fn(() => file),
    exists: vi.fn().mockResolvedValue([true]),
    getMetadata: vi.fn().mockResolvedValue([
      {
        iamConfiguration: {
          uniformBucketLevelAccess: { enabled: true },
          publicAccessPrevention: 'enforced',
        },
      },
    ]),
  };
  return {
    adapter: new GcsPrivateStorageAdapter(' offers-private ', bucket as unknown as Bucket),
    bucket,
    file,
  };
}

describe('GcsPrivateStorageAdapter', () => {
  it('validates keys and rejects an empty bucket name', () => {
    expect(validateStorageKey('offer_123.pdf')).toBe('offer_123.pdf');
    for (const key of ['', ' leading.pdf', 'a', '../secret.pdf', 'folder/file.pdf', 'a\\b.pdf']) {
      expect(() => validateStorageKey(key)).toThrow('Invalid storage key format.');
    }
    expect(() => new GcsPrivateStorageAdapter('   ', {} as Bucket)).toThrow(
      'GCS_BUCKET_NAME is required',
    );
  });

  it('stores PDFs under a private prefix with non-cacheable metadata', async () => {
    const { adapter, bucket, file } = makeAdapter();
    const contents = Buffer.from('%PDF-private');

    await adapter.putPrivateObject('offer_123.pdf', contents);

    expect(bucket.file).toHaveBeenCalledWith('private-offers/offer_123.pdf');
    expect(file.save).toHaveBeenCalledWith(
      contents,
      expect.objectContaining({
        resumable: false,
        contentType: 'application/pdf',
        metadata: { contentType: 'application/pdf', cacheControl: 'no-store' },
      }),
    );
  });

  it('wraps upload failures and rejects unsafe keys before contacting storage', async () => {
    const { adapter, file } = makeAdapter();
    file.save.mockRejectedValueOnce(new Error('permission denied'));

    await expect(adapter.putPrivateObject('offer_123.pdf', Buffer.from('pdf'))).rejects.toThrow(
      StorageUnavailableError,
    );
    await expect(adapter.putPrivateObject('../private.pdf', Buffer.from('pdf'))).rejects.toThrow(
      'Invalid storage key format.',
    );
    expect(file.save).toHaveBeenCalledTimes(1);
  });

  it('returns null for absent objects and returns downloaded bytes when present', async () => {
    const { adapter, file } = makeAdapter();
    file.exists.mockResolvedValueOnce([false]);
    expect(await adapter.getPrivateObject('offer_123.pdf')).toBeNull();

    file.exists.mockResolvedValueOnce([true]);
    file.download.mockResolvedValueOnce([new Uint8Array([1, 2, 3])]);
    expect(await adapter.getPrivateObject('offer_123.pdf')).toEqual(Buffer.from([1, 2, 3]));
  });

  it('treats GCS 404 as missing and wraps other retrieval errors', async () => {
    const { adapter, file } = makeAdapter();
    file.exists.mockRejectedValueOnce({ code: 404 });
    expect(await adapter.getPrivateObject('offer_123.pdf')).toBeNull();

    file.exists.mockResolvedValueOnce([true]);
    file.download.mockRejectedValueOnce(new Error('network down'));
    await expect(adapter.getPrivateObject('offer_123.pdf')).rejects.toThrow(
      StorageUnavailableError,
    );
  });

  it('reports existence and wraps failed existence checks', async () => {
    const { adapter, file } = makeAdapter();
    file.exists.mockResolvedValueOnce([true]).mockResolvedValueOnce([false]);
    expect(await adapter.exists('offer_123.pdf')).toBe(true);
    expect(await adapter.exists('offer_123.pdf')).toBe(false);

    file.exists.mockRejectedValueOnce(new Error('unavailable'));
    await expect(adapter.exists('offer_123.pdf')).rejects.toThrow(StorageUnavailableError);
  });

  it('checks bucket availability and required security controls', async () => {
    const { adapter, bucket } = makeAdapter();
    expect(await adapter.checkHealth()).toMatchObject({
      ok: true,
      driver: 'gcs',
      bucketName: 'offers-private',
      uniformBucketLevelAccess: true,
      publicAccessPrevention: 'enforced',
    });

    bucket.getMetadata.mockResolvedValueOnce([{}]);
    expect(await adapter.checkHealth()).toMatchObject({
      ok: false,
      uniformBucketLevelAccess: false,
      publicAccessPrevention: 'unspecified',
    });

    bucket.exists.mockResolvedValueOnce([false]);
    expect(await adapter.checkHealth()).toMatchObject({ ok: false, bucketName: 'offers-private' });

    bucket.exists.mockRejectedValueOnce(new Error('permission denied'));
    expect(await adapter.checkHealth()).toMatchObject({
      ok: false,
      message: 'GCS bucket health check failed: permission denied',
    });
  });
});
