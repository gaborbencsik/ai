import { fail } from '../cli/common/core.mjs';
const identity = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
/** Private worker seam: preserve preflight input bytes and reject changed live identity. */
export function sealSnapshotHandle(handle, snapshot) {
  const stat = handle.stat.bind(handle); let position = 0;
  handle.stat = async (...args) => {
    const current = await stat({ bigint: true });
    if (identity(current) !== snapshot.identity) fail('wrapper-input-changed', 'Preflight input identity changed; no new manifest reads admitted');
    return args[0]?.bigint ? current : stat(...args);
  };
  handle.read = async (buffer, offset = 0, length = buffer.length, explicitPosition = null) => {
    const at = explicitPosition ?? position;
    const bytesRead = Math.max(0, Math.min(length, snapshot.bytes.length - at));
    snapshot.bytes.copy(buffer, offset, at, at + bytesRead);
    if (explicitPosition === null) position += bytesRead;
    return { bytesRead, buffer };
  };
  return handle;
}
