// Minimal Shell Link (.lnk) parser exposing display name, target and arguments.
function readUtf16z(buf, start) {
  let end = start
  while (end + 1 < buf.length && !(buf[end] === 0 && buf[end + 1] === 0)) end += 2
  return { text: buf.subarray(start, end).toString('utf16le'), next: Math.min(buf.length, end + 2) }
}

let gbkDecoder = null
try { gbkDecoder = new TextDecoder('gbk') } catch {}
function decodeAnsi(bytes) {
  if (!bytes || !bytes.some((b) => b >= 0x80)) return bytes ? bytes.toString('latin1') : ''
  try { if (gbkDecoder) return gbkDecoder.decode(bytes) } catch {}
  return bytes.toString('latin1')
}

function readAnsiZ(buf, start, limit = buf.length) {
  if (start < 0 || start >= limit) return ''
  let end = start
  while (end < limit && buf[end] !== 0) end++
  return decodeAnsi(buf.subarray(start, end))
}

// Minimal Shell Link (.lnk) parser. Returns null when the buffer is not a
// valid shortcut; never throws on malformed input.
export function parseLnk(buffer) {
  try {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
    if (buf.length < 0x4c || buf.readUInt32LE(0) !== 0x4c) return null
    const flags = buf.readUInt32LE(0x14)
    let off = 0x4c
    if (flags & 0x01) {
      if (off + 2 > buf.length) return null
      const idListSize = buf.readUInt16LE(off)
      off += 2 + idListSize
      if (off > buf.length) return null
    }
    let target = ''
    if (flags & 0x02) {
      if (off + 8 > buf.length) return null
      const linkInfoStart = off
      const linkInfoSize = buf.readUInt32LE(off)
      const headerSize = buf.readUInt32LE(off + 4)
      const liFlags = buf.readUInt32LE(off + 8)
      const localBaseOffset = buf.readUInt32LE(off + 16)
      // LinkInfo layout: VolumeIDOffset(12), LocalBasePathOffset(16),
      // CommonNetworkRelativeLinkOffset(20), CommonPathSuffixOffset(24).
      const commonSuffixOffset = buf.readUInt32LE(off + 24)
      const localLimit = Math.min(buf.length, linkInfoStart + linkInfoSize)
      let base = ''
      let suffix = ''
      if (liFlags & 0x01) {
        if (headerSize >= 0x24 && off + 36 <= buf.length) {
          const uBase = buf.readUInt32LE(off + 28)
          const uSuffix = buf.readUInt32LE(off + 32)
          if (uBase && linkInfoStart + uBase < localLimit) {
            const r = readUtf16z(buf, linkInfoStart + uBase)
            base = r.text
          }
          if (uSuffix && linkInfoStart + uSuffix < localLimit) {
            const r = readUtf16z(buf, linkInfoStart + uSuffix)
            suffix = r.text
          }
        }
        if (!base && localBaseOffset) base = readAnsiZ(buf, linkInfoStart + localBaseOffset, localLimit)
        if (!suffix && commonSuffixOffset) suffix = readAnsiZ(buf, linkInfoStart + commonSuffixOffset, localLimit)
        if (base && suffix) target = base.endsWith('\\') ? base + suffix.replace(/^\\+/, '') : `${base}\\${suffix.replace(/^\\+/, '')}`
        else target = base || suffix
      }
      off = linkInfoStart + linkInfoSize
      if (off > buf.length) return null
    }
    const strings = {}
    const readData = () => {
      if (off + 2 > buf.length) return ''
      const count = buf.readUInt16LE(off)
      off += 2
      const bytes = Math.min(buf.length - off, count * 2)
      const text = buf.subarray(off, off + bytes).toString('utf16le')
      off += bytes
      return text.replace(/\0+$/, '')
    }
    if (flags & 0x04) strings.name = readData()
    if (flags & 0x08) strings.relativePath = readData()
    if (flags & 0x10) strings.workingDir = readData()
    if (flags & 0x20) strings.args = readData()
    if (flags & 0x40) strings.iconLocation = readData()
    if (strings.relativePath && !target) strings.relativePath = strings.relativePath
    return {
      valid: true,
      flags,
      target,
      relativePath: strings.relativePath || '',
      workingDir: strings.workingDir || '',
      args: strings.args || '',
      name: strings.name || '',
    }
  } catch {
    return null
  }
}
