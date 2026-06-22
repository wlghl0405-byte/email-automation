async function pushToReportSheet({ date, responseCount, totalCount, note }) {
  const url = process.env.GOOGLE_SHEETS_WEBHOOK_URL || '';
  if (!url) throw new Error('GOOGLE_SHEETS_WEBHOOK_URL이 .env에 설정되지 않았습니다.');

  const responseRate = ((responseCount / totalCount) * 100).toFixed(1);

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date, responseCount, totalCount, responseRate, note }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) throw new Error(`Apps Script 응답 오류: HTTP ${res.status}`);
  const json = await res.json().catch(() => ({}));
  return { date, responseCount, totalCount, responseRate, note, ...json };
}

module.exports = { pushToReportSheet };
