export const submissionLabels = { journal: '期刊投稿', conference: '会议投稿', both: '期刊和会议均可' };

export function venueLabel(type = 'journal') {
  return { journal: '期刊', conference: '会议', both: '期刊与会议' }[type];
}
