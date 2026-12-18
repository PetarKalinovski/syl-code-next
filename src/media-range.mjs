export const mediaChunk = 256 * 1024;
export class MediaVersionChanged extends Error {}
const maxImage = 32 * 1024 * 1024;
const invalid = () => new Error("Couldn’t verify this media response.");
const positive = (x) => Number.isSafeInteger(x) && x > 0;

export function signedMediaUrl(origin, asset) {
  const path = asset?.relativeUrl;
  if (typeof path !== "string" || path.length > 4096 ||
      !/^\/api\/assets\/[\w-]+\.[\w-]+\/[^\s\\/?#]+$/u.test(path) ||
      !Number.isSafeInteger(asset.expiresAt) || asset.expiresAt <= Date.now()) throw invalid();
  const name = decodeURIComponent(path.split("/").at(-1));
  const url = new URL(path, origin);
  if (/[/\\\p{Cc}]/u.test(name) || name === "." || name === ".." ||
      url.protocol !== "https:" || url.href !== origin + path) throw invalid();
  return url.href;
}

function parse(header) {
  if (header === null) return { start: 0, end: mediaChunk - 1 };
  const parts = /^bytes=(\d{0,16})-(\d{0,16})$/i.exec(header);
  if (!parts) return;
  if (!parts[1]) {
    const size = Number(parts[2]);
    if (positive(size)) return { suffix: Math.min(size, mediaChunk) };
    return;
  }
  const start = Number(parts[1]);
  const end = parts[2] ? Number(parts[2]) : Number.MAX_SAFE_INTEGER;
  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end)
    return { start, end: Math.min(end, start + mediaChunk - 1) };
}

async function readChunk(response, length, check) {
  const reader = response.body.getReader();
  const bytes = new Uint8Array(length);
  let n = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      check();
      if (done) break;
      if (n + value.byteLength > length) throw invalid();
      bytes.set(value, n);
      n += value.byteLength;
    }
    if (n !== length) throw invalid();
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function rangeReader({ request, url, media, signal, checkAccess, validator = {} }) {
  let total = media.sizeBytes;
  let etag = validator.etag;
  let verified;
  const headers = {
    "Access-Control-Allow-Origin": "*", "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "Content-Type": media.mimeType,
  };
  const unavailable = () => new Response(null, {
    status: 416, headers: { ...headers, ...(total !== undefined && { "Content-Range": "bytes */" + total }) },
  });

  return async (client, { verify = false } = {}) => {
    if (client.method !== "GET") return new Response(null, { status: 405 });
    const header = verify ? null : client.headers.get("range");
    const range = parse(header);
    if (!range || (total && range.start >= total)) return unavailable();
    const controller = new AbortController();
    const active = AbortSignal.any([signal, client.signal, controller.signal]);
    const check = () => {
      checkAccess();
      active.throwIfAborted();
    };

    async function read(part) {
      check();
      const value = part.suffix ? "-" + part.suffix : part.start + "-" + part.end;
      const response = await request(url, {
        method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
        referrerPolicy: "no-referrer", signal: active,
        headers: { Range: "bytes=" + value, "Accept-Encoding": "identity" },
      });
      try {
        check();
        if (response.redirected || (response.url && response.url !== url)) throw invalid();
        const h = response.headers;
        const content = h.get("content-range");
        const unsatisfied = /^bytes \*\/(\d+)$/.exec(content);
        if (response.status === 416 && unsatisfied) {
          const size = Number(unsatisfied[1]);
          if (!Number.isSafeInteger(size) || (total !== undefined && total !== size) ||
              (size !== 0 && (part.suffix || part.start < size))) throw invalid();
          total = size;
          await response.body?.cancel();
          return;
        }
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(content);
        if (response.status !== 206 || !match || !response.body ||
            h.get("content-type")?.split(";")[0].trim().toLowerCase() !== media.mimeType ||
            (h.has("content-encoding") && h.get("content-encoding") !== "identity")) throw invalid();
        const [, start, end, size] = match.map(Number);
        const length = end - start + 1;
        if (!positive(size) || (total !== undefined && total !== size) ||
            (media.mimeType.startsWith("image/") && size > maxImage) ||
            start !== (part.suffix ? Math.max(0, size - part.suffix) : part.start) ||
            end !== (part.suffix ? size - 1 : Math.min(size - 1, part.end)) ||
            !positive(length) || length > mediaChunk ||
            (h.has("content-length") && Number(h.get("content-length")) !== length)) throw invalid();
        const tag = h.get("etag");
        if (etag !== undefined && etag !== tag)
          throw new MediaVersionChanged("Couldn’t verify this media version.");
        // Pin before awaiting the body. A second seek can begin while it streams.
        etag = tag;
        // Only a strong, quoted ETag can identify a file across fresh signed URLs.
        if (tag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag)) validator.etag = tag;
        total = size;
        const bytes = await readChunk(response, length, check);
        return { content, bytes, end };
      } catch (error) {
        if (!response.body?.locked) await response.body?.cancel().catch(() => {});
        throw error;
      }
    }

    // A renewed URL is checked before the player sees it. Reuse the verified
    // first chunk for a normal GET or an initial open-ended range.
    if (verify) {
      verified = await read(range);
      if (!verified) throw invalid();
      return;
    }
    const first = verified && range.start === 0 && range.end >= verified.end ? verified : await read(range);
    verified = undefined;
    if (!first) return unavailable();
    check();
    if (header !== null) return new Response(first.bytes, {
      status: 206, headers: {
        ...headers, "Content-Range": first.content, "Content-Length": String(first.bytes.length),
      },
    });

    // An image fetch has no Range header. Continue it lazily with the same
    // upstream byte budget and stop when the viewer closes.
    let next = first.end + 1;
    const body = new ReadableStream({
      start(stream) {
        stream.enqueue(first.bytes);
        if (next === total) stream.close();
      },
      async pull(stream) {
        const chunk = await read({ start: next, end: Math.min(total, next + mediaChunk) - 1 });
        if (!chunk) throw invalid();
        check();
        stream.enqueue(chunk.bytes);
        next = chunk.end + 1;
        if (next === total) stream.close();
      },
      cancel() { controller.abort(); },
    }, { highWaterMark: 0 });
    return new Response(body, { headers: { ...headers, "Content-Length": String(total) } });
  };
}
