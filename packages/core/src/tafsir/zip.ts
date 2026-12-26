/**
 * Reads the one file inside a QUL export zip.
 *
 * QUL ships each export as a zip holding a single SQLite file. Bun has no zip
 * reader and the image carries no `unzip`, and a dependency for forty lines of
 * format parsing would be one more thing for the supply-chain gate to vet. The
 * entry is inflated with the runtime's own zlib and its CRC-32 checked, so a
 * truncated or corrupt download fails here rather than as a confusing SQLite
 * error later.
 */

import { inflateRawSync } from "node:zlib";
import { ValidationError } from "../errors.ts";

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Every file entry in the archive (directories skipped). Sizes and offsets
 * come from the central directory, because a local header may defer them to a
 * data descriptor.
 */
export function readZip(buf: Uint8Array): ZipEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (view.getUint32(i, true) === END_OF_CENTRAL) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ValidationError("not a zip archive (no end-of-central-directory record)");

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== CENTRAL_HEADER) throw new ValidationError("corrupt zip central directory");
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (compressed === 0xffffffff || size === 0xffffffff) throw new ValidationError(`zip64 entry not supported: ${name}`);

    if (view.getUint32(local, true) !== LOCAL_HEADER) throw new ValidationError(`corrupt zip local header: ${name}`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = buf.subarray(start, start + compressed);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = new Uint8Array(inflateRawSync(raw));
    else throw new ValidationError(`unsupported zip compression method ${method}: ${name}`);
    if (data.length !== size || crc32(data) !== crc) throw new ValidationError(`zip entry failed its CRC check: ${name}`);
    entries.push({ name, data });
  }
  return entries;
}
