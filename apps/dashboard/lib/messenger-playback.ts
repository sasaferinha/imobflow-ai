// Playback-only formats. No URL, filename or provider MIME is sent to the
// browser as a response type. Check the bytes and return a fixed audio type.
export function playbackLabel(raw: unknown) {
  if (typeof raw !== 'string') return '';
  const label = raw.split(';')[0].trim().toLowerCase();
  if (['audio/aac', 'audio/x-aac', 'audio/aacp', 'audio/adts', 'audio/mp4a-latm'].includes(label)) return 'audio/aac';
  if (['audio/webm', 'video/webm'].includes(label)) return 'audio/webm';
  if (['audio/wave', 'audio/wav', 'audio/x-wav', 'audio/vnd.wave'].includes(label)) return 'audio/wav';
  if (['audio/opus', 'audio/x-ogg'].includes(label)) return 'audio/ogg';
  if (['audio/x-mp3', 'audio/x-mpeg'].includes(label)) return 'audio/mpeg';
  // The ambiguous MP4 branch requires explicit sound handlers on every track.
  if (['audio/x-mp4', 'application/mp4', 'audio/3gpp'].includes(label)) return 'video/mp4';
  return '';
}

// Two complete ADTS frames distinguish AAC from an MPEG frame sync prefix.
function adts(bytes: Uint8Array) {
  let pos = 0;
  for (let i = 0; i < 2; i++) {
    if (pos + 7 > bytes.length || bytes[pos] !== 255 || (bytes[pos+1] & 246) !== 240 ||
        ((bytes[pos+2] >> 2) & 15) > 12) return false;
    const length = ((bytes[pos+3] & 3) << 11) | (bytes[pos+4] << 3) | (bytes[pos+5] >> 5);
    if (length <= (bytes[pos+1] & 1 ? 7 : 9) || length > bytes.length - pos) return false;
    pos += length;
  }
  return true;
}

function wave(b: Buffer) {
  if (b.length < 44 || b.toString('latin1',0,4) !== 'RIFF' || b.toString('latin1',8,12) !== 'WAVE' ||
      b.readUInt32LE(4) + 8 !== b.length) return false;
  let format = false, pos = 12;
  for (let i = 0; i < 128 && pos + 8 <= b.length; i++) {
    const name = b.toString('latin1',pos,pos+4), size = b.readUInt32LE(pos+4);
    pos += 8;
    if (size > b.length - pos) return false;
    if (name === 'fmt ') format = size >= 16 && [1,3].includes(b.readUInt16LE(pos)) &&
      [1,2].includes(b.readUInt16LE(pos+2)) && b.readUInt32LE(pos+4) > 0;
    if (name === 'data') return format && size > 0;
    pos += size + (size % 2);
  }
  return false;
}

// Parse only the bounded EBML header, segment and track table. Never scan
// compressed frame data for codec strings. Unknown length is allowed for a
// live MediaRecorder segment but not for a track or codec.
function webm(b: Buffer) {
  if (b.length < 16 || b.readUInt32BE(0) !== 0x1a45dfa3) return false;
  let budget = 512;
  function elements(start: number, end: number, level: number): boolean {
    let audio = false, codec = false, found = false;
    while (start < end) {
      if (--budget < 0 || start > 262144) return false;
      const width = Math.clz32(b[start]) - 23;
      if (width > 4 || start + width >= end) return false;
      const id = b.readUIntBE(start, width);
      start += width;
      const len = Math.clz32(b[start]) - 23;
      if (len > 8 || start + len > end) return false;
      let size = b[start] & (255 >> len);
      let unknown = size === (255 >> len);
      for (let i = 1; i < len; i++) {
        size = size * 256 + b[start+i];
        unknown = unknown && b[start+i] === 255;
      }
      start += len;
      if (unknown && level === 0 && id === 0x18538067) size = end - start;
      else if (unknown || size > end - start) return false;
      if (level === 0 && id === 0x18538067) return elements(start,start+size,1);
      if (level === 1 && id === 0x1654ae6b) return elements(start,start+size,2);
      if (level === 2 && id === 0xae) {
        if (!elements(start,start+size,3)) return false;
        found = true;
      }
      if (level === 3 && id === 0x83) {
        if (audio || size !== 1 || b[start] !== 2) return false;
        audio = true;
      }
      if (level === 3 && id === 0x86) {
        if (codec || size > 16 || !['A_OPUS','A_VORBIS'].includes(b.toString('latin1',start,start+size))) return false;
        codec = true;
      }
      start += size;
    }
    return level === 2 ? found : level === 3 && audio && codec;
  }
  return elements(0,b.length,0);
}

export function playbackContainer(bytes: Uint8Array) {
  const b = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (adts(b)) return 'audio/aac';
  if (wave(b)) return 'audio/wav';
  if (webm(b)) return 'audio/webm';
  return '';
}
