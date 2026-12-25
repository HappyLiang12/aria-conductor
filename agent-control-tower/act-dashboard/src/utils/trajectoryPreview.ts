const BANNER_MARKER = 'Tips for getting started';
const BANNER_BOX_LINE = /[│╭╰─]/;
const REPLY_MARKER = /^▪\s*\S/;

export function stripCliStartupBanner(content: string): string {
  if (!content || !content.includes(BANNER_MARKER)) return content;
  const lines = content.split('\n');
  const markerIndex = lines.findIndex((line) => line.includes(BANNER_MARKER));
  if (markerIndex === -1) return content;

  let bannerEnd = markerIndex;
  for (let i = markerIndex; i < lines.length; i++) {
    if (lines[i].includes('╰')) {
      bannerEnd = i;
      break;
    }
  }
  if (bannerEnd === markerIndex) {
    for (let i = markerIndex + 1; i < lines.length && BANNER_BOX_LINE.test(lines[i]); i++) {
      bannerEnd = i;
    }
  }

  const after = lines.slice(bannerEnd + 1);
  const replyIndex = after.findIndex((line) => REPLY_MARKER.test(line.trimStart()));
  const stripped = replyIndex >= 0
    ? after.slice(replyIndex).join('\n').trim()
    : after.join('\n').trim();
  if (!stripped) return content.trim();
  return stripped;
}
