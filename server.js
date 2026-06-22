require('dotenv').config();

const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const matcher = require('./lib/matcher');
const mailer = require('./lib/mailer');
const reporter = require('./lib/sheets-reporter');
const { DEFAULT_SUBJECT, DEFAULT_BODY } = require('./lib/default-template');

const app = express();
const DATA_DIR = path.join(__dirname, 'data');
const DOCS_DIR = path.join(__dirname, 'docs');
fs.mkdirSync(DATA_DIR, { recursive: true });

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use('/static', express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true, limit: '5mb', parameterLimit: 10000 }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'default-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 8 }, // 8시간
}));

const APP_PASSWORD = process.env.APP_PASSWORD || '';
const jobs = new Map(); // 백그라운드 발송 작업 저장소

function requireAuth(req, res, next) {
  if (req.session.authenticated) return next();
  res.redirect('/login');
}

app.get('/login', (req, res) => res.render('login', { error: null }));
app.post('/login', (req, res) => {
  if (req.body.password === APP_PASSWORD) {
    req.session.authenticated = true;
    res.redirect('/');
  } else {
    res.render('login', { error: '비밀번호가 올바르지 않습니다.' });
  }
});
app.get('/logout', (req, res) => { req.session.destroy(); res.redirect('/login'); });

const RUN_ID_RE = /^[0-9a-f-]{36}$/i;
const ALLOWED_EXTS = ['.xlsx', '.xls', '.csv'];

// .env의 SURVEY_SHEET_URL을 CSV 내보내기 URL로 변환
const SHEET_CSV_URL = (() => {
  const raw = (process.env.SURVEY_SHEET_URL || '').trim();
  const idMatch = raw.match(/\/spreadsheets\/d\/([^/?#]+)/);
  if (!idMatch) return null;
  const gidMatch = raw.match(/[?&#]gid=(\d+)/);
  const gid = gidMatch ? gidMatch[1] : '0';
  return `https://docs.google.com/spreadsheets/d/${idMatch[1]}/export?format=csv&gid=${gid}`;
})();

const SURVEY_URL = process.env.SURVEY_URL || '';
const SURVEY_START_DATE = process.env.SURVEY_START_DATE || '';
const SURVEY_DEADLINE = process.env.SURVEY_DEADLINE || '';

function findOrgFile() {
  if (!fs.existsSync(DOCS_DIR)) {
    throw new Error('docs/ 폴더가 없습니다. 조직도 파일을 docs/ 폴더에 넣어 주세요.');
  }
  const files = fs.readdirSync(DOCS_DIR).filter(
    (f) => ALLOWED_EXTS.includes(path.extname(f).toLowerCase()) && !f.startsWith('~$')
  );
  if (files.length === 0) {
    throw new Error('docs/ 폴더에 조직도 파일이 없습니다.');
  }
  return path.join(DOCS_DIR, files[0]);
}

function findUploadedFile(runId, fieldname) {
  if (!RUN_ID_RE.test(runId)) {
    throw new Error('유효하지 않은 요청입니다. 처음부터 다시 시도해 주세요.');
  }
  const dir = path.join(DATA_DIR, runId);
  if (!fs.existsSync(dir)) {
    throw new Error('세션이 만료되었습니다. 처음부터 다시 시도해 주세요.');
  }
  const found = fs.readdirSync(dir).find((f) => f.startsWith(fieldname));
  if (!found) {
    throw new Error(`${fieldname} 파일을 찾을 수 없습니다. 처음부터 다시 시도해 주세요.`);
  }
  return path.join(dir, found);
}

function broadcastToJob(job, eventName, data) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of job.sseClients) {
    client.write(payload);
  }
}

// 1단계: 구글 시트 fetch → 미응답자 실시간 계산
async function handleStatus(req, res) {
  try {
    if (!SHEET_CSV_URL) {
      throw new Error('.env에 SURVEY_SHEET_URL이 설정되지 않았습니다.');
    }

    const fetchRes = await fetch(SHEET_CSV_URL);
    if (!fetchRes.ok) {
      throw new Error(
        `구글 시트를 가져올 수 없습니다 (HTTP ${fetchRes.status}). ` +
          '시트가 "링크 있는 사람 보기" 공유 상태인지 확인해 주세요.'
      );
    }
    const csvBuffer = Buffer.from(await fetchRes.arrayBuffer());

    const runId = crypto.randomUUID();
    const dir = path.join(DATA_DIR, runId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'responses.csv'), csvBuffer);

    const orgRows = matcher.readOrgSheet(findOrgFile());
    const sheetData = matcher.readSheetFromBuffer(csvBuffer);

    if (sheetData.headers.length === 0) {
      throw new Error('구글 시트에서 헤더를 읽지 못했습니다.');
    }

    const responseEmployeeId = matcher.detectResponseMapping(sheetData.headers).employeeId;
    const nonRespondents = matcher.findNonRespondentsFromOrg(orgRows, sheetData.rows, {
      employeeId: responseEmployeeId,
    });

    res.render('status', {
      runId,
      responseEmployeeId,
      nonRespondents,
      totalOrgCount: orgRows.length,
      totalResponseCount: sheetData.rows.length,
      responseRate: ((sheetData.rows.length / orgRows.length) * 100).toFixed(1),
      fetchedAt: new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }),
    });
  } catch (err) {
    res.status(400).render('error', { message: err.message });
  }
}

app.get('/', requireAuth, handleStatus);
app.get('/status', requireAuth, handleStatus);

// 2단계: 미응답자 확인 + 메일 내용 편집
app.post('/preview', requireAuth, (req, res) => {
  try {
    const runId = req.body.runId;
    if (!RUN_ID_RE.test(runId)) {
      throw new Error('유효하지 않은 요청입니다. 처음부터 다시 시도해 주세요.');
    }

    const orgRows = matcher.readOrgSheet(findOrgFile());
    const responsePath = findUploadedFile(runId, 'responses');
    const response = matcher.readSheet(responsePath);

    const responseEmployeeId =
      req.body.responseEmployeeId || matcher.detectResponseMapping(response.headers).employeeId;

    if (!response.headers.includes(responseEmployeeId)) {
      throw new Error(`응답 파일에서 '${responseEmployeeId}' 컬럼을 찾을 수 없습니다.`);
    }

    const recipients = matcher.findNonRespondentsFromOrg(orgRows, response.rows, {
      employeeId: responseEmployeeId,
    });

    res.render('preview', {
      runId,
      responseHeaders: response.headers,
      responseEmployeeId,
      recipients,
      totalOrgCount: orgRows.length,
      totalResponseCount: response.rows.length,
      subject: req.body.subject || DEFAULT_SUBJECT,
      body: req.body.body || DEFAULT_BODY,
    });
  } catch (err) {
    res.status(400).render('error', { message: err.message });
  }
});

// 3단계: 백그라운드 발송 시작 → /progress/:jobId 로 리다이렉트
app.post('/send', requireAuth, (req, res) => {
  try {
    const { runId, subject, body, responseEmployeeId } = req.body;
    if (!subject || !body) throw new Error('메일 제목과 본문을 입력해 주세요.');

    const orgRows = matcher.readOrgSheet(findOrgFile());
    const responsePath = findUploadedFile(runId, 'responses');
    const response = matcher.readSheet(responsePath);
    const nonRespondents = matcher.findNonRespondentsFromOrg(orgRows, response.rows, {
      employeeId: responseEmployeeId,
    });

    let selectedIds = req.body.selectedIds || [];
    if (!Array.isArray(selectedIds)) selectedIds = [selectedIds];
    const selectedSet = new Set(selectedIds);
    const recipients = nonRespondents.filter((r) => selectedSet.has(r.employeeId));
    if (recipients.length === 0) throw new Error('발송 대상으로 선택된 사람이 없습니다.');

    const jobId = crypto.randomUUID();
    const job = {
      jobId,
      runId,
      status: 'running',
      results: null,
      sent: 0,
      total: recipients.length,
      error: null,
      sseClients: new Set(),
    };
    jobs.set(jobId, job);

    // 백그라운드 발송 (await 없이 즉시 응답)
    (async () => {
      try {
        const transporter = mailer.createTransporter();
        const results = await mailer.sendReminderEmails({
          transporter,
          recipients,
          subjectTemplate: subject,
          bodyTemplate: body,
          surveyUrl: SURVEY_URL,
          startDate: SURVEY_START_DATE,
          deadline: SURVEY_DEADLINE,
          onProgress: (event) => {
            if (event.type === 'mail') job.sent = event.sent;
            broadcastToJob(job, event.type, event);
          },
        });

        // 결과 CSV 저장
        const csvLines = ['사번,이름,부서,이메일,상태,에러'];
        for (const r of results) {
          const err = (r.error || '').replace(/[\r\n,]/g, ' ');
          csvLines.push([r.employeeId, r.name, r.department, r.email, r.status, err].join(','));
        }
        fs.writeFileSync(
          path.join(DATA_DIR, runId, 'result.csv'),
          String.fromCharCode(0xfeff) + csvLines.join('\n'),
          'utf-8'
        );

        job.status = 'done';
        job.results = results;
        broadcastToJob(job, 'done', {
          successCount: results.filter((r) => r.status === 'success').length,
          failCount: results.filter((r) => r.status === 'fail').length,
          jobId,
        });
        for (const client of job.sseClients) client.end();
        job.sseClients.clear();
      } catch (err) {
        job.status = 'error';
        job.error = err.message;
        broadcastToJob(job, 'error', { message: err.message });
        for (const client of job.sseClients) client.end();
        job.sseClients.clear();
      }
    })();

    res.redirect(`/progress/${jobId}`);
  } catch (err) {
    res.status(400).render('error', { message: err.message });
  }
});

// 발송 진행률 페이지
app.get('/progress/:jobId', requireAuth, (req, res) => {
  const { jobId } = req.params;
  if (!RUN_ID_RE.test(jobId)) return res.status(404).render('error', { message: '작업을 찾을 수 없습니다.' });
  const job = jobs.get(jobId);
  if (!job) return res.status(404).render('error', { message: '작업을 찾을 수 없습니다.' });
  if (job.status === 'error') return res.render('error', { message: job.error });

  const successCount = job.results ? job.results.filter((r) => r.status === 'success').length : 0;
  const failCount = job.results ? job.results.filter((r) => r.status === 'fail').length : 0;

  res.render('progress', {
    jobId,
    runId: job.runId,
    sent: job.sent,
    total: job.total,
    done: job.status === 'done',
    successCount,
    failCount,
  });
});

// SSE 진행률 스트림
app.get('/api/progress/:jobId', requireAuth, (req, res) => {
  const { jobId } = req.params;
  if (!RUN_ID_RE.test(jobId)) { res.status(404).end(); return; }
  const job = jobs.get(jobId);
  if (!job) { res.status(404).end(); return; }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  if (job.status === 'done') {
    const successCount = job.results.filter((r) => r.status === 'success').length;
    const failCount = job.results.filter((r) => r.status === 'fail').length;
    res.write(`event: done\ndata: ${JSON.stringify({ successCount, failCount, jobId })}\n\n`);
    res.end();
    return;
  }

  if (job.status === 'error') {
    res.write(`event: error\ndata: ${JSON.stringify({ message: job.error })}\n\n`);
    res.end();
    return;
  }

  // 연결 직후 현재 진행 상태 전송
  res.write(`event: state\ndata: ${JSON.stringify({ sent: job.sent, total: job.total })}\n\n`);

  job.sseClients.add(res);

  // 연결 유지용 heartbeat
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    job.sseClients.delete(res);
  });
});

// 발송 결과 상세 페이지
app.get('/result/:jobId', requireAuth, (req, res) => {
  const { jobId } = req.params;
  if (!RUN_ID_RE.test(jobId)) return res.status(404).render('error', { message: '결과를 찾을 수 없습니다.' });
  const job = jobs.get(jobId);
  if (!job || job.status !== 'done') return res.status(404).render('error', { message: '결과를 찾을 수 없습니다.' });
  res.render('result', {
    runId: job.runId,
    results: job.results,
    successCount: job.results.filter((r) => r.status === 'success').length,
    failCount: job.results.filter((r) => r.status === 'fail').length,
  });
});

// 보고용 응답 현황 조회 (handleStatus와 동일한 로직)
async function fetchSurveyStatus() {
  const fetchRes = await fetch(SHEET_CSV_URL);
  if (!fetchRes.ok) throw new Error(`구글 시트 조회 실패 (HTTP ${fetchRes.status})`);
  const csvBuffer = Buffer.from(await fetchRes.arrayBuffer());

  const orgRows = matcher.readOrgSheet(findOrgFile());
  const sheetData = matcher.readSheetFromBuffer(csvBuffer);
  const responseEmployeeId = matcher.detectResponseMapping(sheetData.headers).employeeId;
  const nonRespondents = matcher.findNonRespondentsFromOrg(orgRows, sheetData.rows, { employeeId: responseEmployeeId });

  const totalOrgCount = orgRows.length;
  const totalResponseCount = sheetData.rows.length;
  const responseRate = ((totalResponseCount / totalOrgCount) * 100).toFixed(1);
  const fetchedAt = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
  const days = ['(일)', '(월)', '(화)', '(수)', '(목)', '(금)', '(토)'];
  const today = `${now.getMonth() + 1}/${now.getDate()}${days[now.getDay()]}`;

  return { totalOrgCount, totalResponseCount, nonRespondentCount: nonRespondents.length, responseRate, fetchedAt, today };
}

const REPORT_SHEET_ID = '1_gdz80Iw1n1ZnDSOo8iVl7sxg9Z4KsZn-dr8PBTIdXA';
const APPS_SCRIPT_CODE = `function doPost(e) {
  var p = JSON.parse(e.postData.contents);
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['날짜', '응답수', '전체 인원', '응답률(%)', '비고']);
    sheet.getRange(1,1,1,5).setFontWeight('bold');
  }
  var data = sheet.getDataRange().getValues();
  var targetRow = -1;
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(p.date)) { targetRow = i + 1; break; }
  }
  var row = [p.date, p.responseCount, p.totalCount, p.responseRate, p.note || ''];
  if (targetRow > 0) {
    sheet.getRange(targetRow, 1, 1, 5).setValues([row]);
  } else {
    sheet.appendRow(row);
  }
  return ContentService.createTextOutput(JSON.stringify({success:true}))
    .setMimeType(ContentService.MimeType.JSON);
}`;

app.get('/report', requireAuth, async (req, res) => {
  try {
    const data = await fetchSurveyStatus();
    res.render('report', {
      ...data,
      webhookConfigured: !!process.env.GOOGLE_SHEETS_WEBHOOK_URL,
      reportSheetId: REPORT_SHEET_ID,
      appsScriptCode: APPS_SCRIPT_CODE,
      defaultNote: '',
      pushResult: null,
      pushError: null,
    });
  } catch (err) {
    res.status(400).render('error', { message: err.message });
  }
});

app.post('/report/push', requireAuth, async (req, res) => {
  let pushResult = null;
  let pushError = null;
  try {
    const { date, note, totalResponseCount, totalOrgCount } = req.body;
    pushResult = await reporter.pushToReportSheet({
      date,
      responseCount: Number(totalResponseCount),
      totalCount: Number(totalOrgCount),
      note,
    });
  } catch (err) {
    pushError = err.message;
  }
  try {
    const data = await fetchSurveyStatus();
    res.render('report', {
      ...data,
      webhookConfigured: !!process.env.GOOGLE_SHEETS_WEBHOOK_URL,
      reportSheetId: REPORT_SHEET_ID,
      appsScriptCode: APPS_SCRIPT_CODE,
      defaultNote: req.body.note || '',
      pushResult,
      pushError,
    });
  } catch (err) {
    res.status(400).render('error', { message: err.message });
  }
});

// 발송 결과 CSV 다운로드
app.get('/download/:runId', requireAuth, (req, res) => {
  try {
    const { runId } = req.params;
    if (!RUN_ID_RE.test(runId)) throw new Error('유효하지 않은 요청입니다.');
    const csvPath = path.join(DATA_DIR, runId, 'result.csv');
    if (!fs.existsSync(csvPath)) throw new Error('다운로드할 결과 파일이 없습니다.');
    res.download(csvPath, 'send_result.csv');
  } catch (err) {
    res.status(400).render('error', { message: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`서버가 실행되었습니다: http://localhost:${PORT}`);
});
