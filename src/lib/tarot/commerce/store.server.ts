import { get, put, BlobNotFoundError, BlobPreconditionFailedError } from '@vercel/blob';

export interface Store {
  read<T>(key: string): Promise<{ value: T; etag: string } | null>;
  write<T>(key: string, value: T, etag?: string): Promise<void>;
  conflict(error: unknown): boolean;
}
export function commerceStore(env = process.env): Store {
  // Preview never shares customer records or free allowances with production.
  const qaNamespace = env['TAROT_QA_NAMESPACE'];
  const namespace = env['VERCEL_ENV'] === 'production' ? 'production' : (qaNamespace && /^[a-f0-9-]{36}$/.test(qaNamespace) ? `preview-${qaNamespace}` : 'preview');
  return {
    async read<T>(key: string) {
      if (!/^[a-z]+\/[a-f0-9-]{20,128}$/.test(key)) throw new Error('Invalid record');
      try {
        const r = await get(`tarot-commerce/v1/${namespace}/${key}.json`, {
          access: 'private', useCache: false, headers: { 'accept-encoding': 'identity' },
          abortSignal: AbortSignal.timeout(8000),
        });
        if (!r) return null;
        if (r.statusCode !== 200 || r.blob.size > 100_000) throw new Error('Record unavailable');
        return { value: await new Response(r.stream).json() as T, etag: r.blob.etag };
      } catch (e) { if (e instanceof BlobNotFoundError) return null; throw e; }
    },
    async write(key, value, etag) {
      await put(`tarot-commerce/v1/${namespace}/${key}.json`, JSON.stringify(value), {
        access: 'private', addRandomSuffix: false, contentType: 'application/json',
        ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
        abortSignal: AbortSignal.timeout(8000),
      });
    },
    conflict: e => e instanceof BlobPreconditionFailedError || (e instanceof Error && /already exists/i.test(e.message)),
  };
}
export async function change<T, R>(store: Store, key: string, initial: () => T, update: (value: T) => R): Promise<R> {
  for (let n = 0; n < 10; n++) {
    const old = await store.read<T>(key);
    const value = old?.value ?? initial();
    const result = update(value);
    try { await store.write(key, value, old?.etag); return result; }
    catch (e) { if (!store.conflict(e) || n === 9) throw e; }
  }
  throw new Error('Record busy');
}
