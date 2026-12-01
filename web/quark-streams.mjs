export const quarkFormats = new Map([
  ['mp4', 'video/mp4'], ['mkv', 'video/x-matroska'], ['webm', 'video/webm'],
  ['mov', 'video/quicktime'], ['ts', 'video/mp2t'], ['avi', 'video/x-msvideo'],
  ['m3u8', 'application/vnd.apple.mpegurl']
]);
export const quarkQualityLabels = new Map([
  ['original', '原画'], ['4k', '4K'], ['2k', '2K'], ['super', '超清'],
  ['high', '高清'], ['normal', '标清'], ['low', '流畅']
]);
const quarkQualityOrder = {
  original: ['original', '4k', '2k', 'super', 'high', 'normal', 'low'],
  '4k': ['4k', '2k', 'super', 'high', 'normal', 'low', 'original'],
  super: ['high', 'normal', 'low', 'super', '2k', '4k', 'original']
};
const knownCodecs = /\b(?:avc[13]|hev1|hvc1|dv(?:he|h1|av|a1)|vp09|av01|mp4a)\.[a-z\d.]+\b|\b(?:opus|vorbis|ac-3|ec-3)\b/gi;

export function quarkStreamDetails(info, quality, format) {
  const codecs = [info.mime_type, info.codecs, info.video_codec, info.audio_codec].join(' ').match(knownCodecs);
  const mime = quarkFormats.get(format);
  const type = codecs?.length ? mime + '; codecs="' + [...new Set(codecs)].join(',') + '"' : mime;
  const width = Number(info.width);
  const height = Number(info.height);
  const dimensions = Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0;
  const label = quarkQualityLabels.get(quality) + (dimensions ? ' · ' + width + '×' + height : '');
  return { format, mime, type, label, original: quality === 'original' };
}

export function orderQuarkStreams(versions, preferred) {
  const seen = new Set();
  return quarkQualityOrder[preferred].flatMap(quality => {
    const stream = versions.get(quality);
    const address = String(stream?.url);
    if (!stream || seen.has(address)) return [];
    seen.add(address);
    return [stream];
  });
}
