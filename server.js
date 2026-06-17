require('dotenv').config();

const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const matcher = require('./lib/matcher');
const mailer = require('./lib/mailer');
const { DEFAULT_SUBJECT, DEFAULT_BODY } = require('./lib/default-template');

const app = express();
const DATA_DIR = path.join(__dirname, 'data');
const DOCS_DIR = path.join(__dirname, 'docs');
fs.mkdirSync(DATA_DIR, { recursive: true });

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use('/static', express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'default-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 8 }, // 8시간
}));

const APP_PASSWORD = process.env.APP_PASSWORD || '';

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

// 3단계: 선택된 미응답자에게 메일 발송
app.post('/send', requireAuth, async (req, res) => {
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

    const transporter = mailer.createTransporter();
    const results = await mailer.sendReminderEmails({
      transporter,
      recipients,
      subjectTemplate: subject,
      bodyTemplate: body,
      surveyUrl: SURVEY_URL,
      startDate: SURVEY_START_DATE,
      deadline: SURVEY_DEADLINE,
    });

    const csvLines = ['사번,이름,부서,이메일,상태,에러'];
    for (const r of results) {
      const error = (r.error || '').replace(/[\r\n,]/g, ' ');
      csvLines.push([r.employeeId, r.name, r.department, r.email, r.status, error].join(','));
    }
    fs.writeFileSync(
      path.join(DATA_DIR, runId, 'result.csv'),
      String.fromCharCode(0xfeff) + csvLines.join('\n'),
      'utf-8'
    );

    res.render('result', {
      runId,
      results,
      successCount: results.filter((r) => r.status === 'success').length,
      failCount: results.filter((r) => r.status === 'fail').length,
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
