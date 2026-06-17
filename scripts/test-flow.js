// 위저드 1~4단계 + SMTP 발송까지 end-to-end로 점검하는 로컬 테스트 스크립트
// 로컬 더미 SMTP 서버를 띄우고, server.js를 자식 프로세스로 실행하여
// /mapping -> /preview -> /send 흐름을 모두 검증한다.

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { SMTPServer } = require('smtp-server');

const ROOT = path.join(__dirname, '..');
const EXAMPLES = path.join(ROOT, 'examples');
const APP_PORT = 3100;
const SMTP_PORT = 2526;
const BASE_URL = `http://127.0.0.1:${APP_PORT}`;

function fail(message) {
  console.error('FAIL:', message);
  process.exitCode = 1;
}

async function waitForServer(url, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch (_) {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('서버가 시작되지 않았습니다');
}

async function main() {
  // 1. 더미 SMTP 서버 시작
  const receivedMessages = [];
  const smtpServer = new SMTPServer({
    secure: false,
    hideSTARTTLS: true,
    authOptional: true,
    onAuth(auth, session, callback) {
      callback(null, { user: auth.username });
    },
    onData(stream, session, callback) {
      let raw = '';
      stream.on('data', (chunk) => { raw += chunk.toString('utf-8'); });
      stream.on('end', () => {
        receivedMessages.push({
          from: session.envelope.mailFrom && session.envelope.mailFrom.address,
          to: session.envelope.rcptTo.map((r) => r.address),
          raw,
        });
        callback();
      });
    },
    logger: false,
  });
  await new Promise((resolve) => smtpServer.listen(SMTP_PORT, '127.0.0.1', resolve));
  console.log(`더미 SMTP 서버 시작: 127.0.0.1:${SMTP_PORT}`);

  // 2. Express 앱을 자식 프로세스로 실행 (더미 SMTP를 가리키도록 env 설정)
  const child = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      DOORAY_SMTP_HOST: '127.0.0.1',
      DOORAY_SMTP_PORT: String(SMTP_PORT),
      DOORAY_SMTP_SECURE: 'false',
      DOORAY_SMTP_USER: 'tester@example.com',
      DOORAY_SMTP_PASSWORD: 'testpass',
      DOORAY_SENDER_NAME: '테스트발신',
      MAIL_SEND_INTERVAL_MS: '50',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[server-err] ${d}`));

  try {
    await waitForServer(`${BASE_URL}/`, 10000);
    console.log('Express 서버 준비 완료');

    // 3. 1단계 -> 2단계: 파일 업로드
    const form = new FormData();
    form.append('orgChart', new Blob([fs.readFileSync(path.join(EXAMPLES, 'org-chart.xlsx'))]), 'org-chart.xlsx');
    form.append('responses', new Blob([fs.readFileSync(path.join(EXAMPLES, 'responses.csv'))]), 'responses.csv');
    form.append('surveyUrl', 'https://forms.gle/test123');
    form.append('deadline', '2026-06-20(금) 18:00');

    const mappingRes = await fetch(`${BASE_URL}/mapping`, { method: 'POST', body: form });
    const mappingHtml = await mappingRes.text();
    if (!mappingRes.ok) throw new Error('POST /mapping 실패: ' + mappingHtml.slice(0, 300));

    const runIdMatch = mappingHtml.match(/name="runId" value="([^"]+)"/);
    if (!runIdMatch) throw new Error('/mapping 응답에서 runId를 찾을 수 없음');
    const runId = runIdMatch[1];
    console.log('runId:', runId);

    // 컬럼 자동 감지 확인 (사번/이름/부서/이메일 selected 여부)
    const expectedSelected = [
      '<option value="사번" selected>사번</option>',
      '<option value="이름" selected>이름</option>',
      '<option value="부서" selected>부서</option>',
      '<option value="이메일" selected>이메일</option>',
    ];
    for (const snippet of expectedSelected) {
      if (!mappingHtml.includes(snippet)) {
        fail(`컬럼 자동 감지 실패: "${snippet}" 가 결과에 없음`);
      }
    }
    console.log('컬럼 자동 감지 OK');

    // 4. 2단계 -> 3단계: 매핑 확정, 미응답자 계산
    const previewParams = new URLSearchParams({
      runId,
      surveyUrl: 'https://forms.gle/test123',
      deadline: '2026-06-20(금) 18:00',
      subject: '[설문 안내] {이름}님, AI 활용 현황 조사 응답을 부탁드립니다 (~{마감일})',
      body: '<p>{이름} / {부서} / {사번}</p><p><a href="{설문URL}">설문 응답하기</a></p>',
      orgEmployeeId: '사번',
      orgName: '이름',
      orgDepartment: '부서',
      orgEmail: '이메일',
      responseEmployeeId: '사번',
    });
    const previewRes = await fetch(`${BASE_URL}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: previewParams.toString(),
    });
    const previewHtml = await previewRes.text();
    if (!previewRes.ok) throw new Error('POST /preview 실패: ' + previewHtml.slice(0, 500));

    const idMatches = [...previewHtml.matchAll(/name="selectedIds" value="([^"]+)"/g)].map((m) => m[1]);
    const expectedIds = ['10002', '10006', '10008', '10010'];
    if (JSON.stringify(idMatches) !== JSON.stringify(expectedIds)) {
      fail(`미응답자 목록 불일치. 기대: ${expectedIds}, 실제: ${idMatches}`);
    } else {
      console.log('미응답자 추출 OK:', idMatches);
    }

    const orgMappingJsonMatch = previewHtml.match(/name="orgMappingJson" value='([^']*)'/);
    const responseMappingJsonMatch = previewHtml.match(/name="responseMappingJson" value='([^']*)'/);
    if (!orgMappingJsonMatch || !responseMappingJsonMatch) {
      throw new Error('/preview 응답에서 매핑 JSON hidden field를 찾을 수 없음');
    }
    const decodeEntities = (s) => s.replace(/&quot;|&#34;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const orgMappingJson = decodeEntities(orgMappingJsonMatch[1]);
    const responseMappingJson = decodeEntities(responseMappingJsonMatch[1]);

    // 5. 3단계 -> 4단계: 선택된 4명에게 발송
    const sendParams = new URLSearchParams();
    sendParams.append('runId', runId);
    sendParams.append('orgMappingJson', orgMappingJson);
    sendParams.append('responseMappingJson', responseMappingJson);
    sendParams.append('surveyUrl', 'https://forms.gle/test123');
    sendParams.append('deadline', '2026-06-20(금) 18:00');
    sendParams.append('subject', '[설문 안내] {이름}님, AI 활용 현황 조사 응답을 부탁드립니다 (~{마감일})');
    sendParams.append('body', '<p>{이름} / {부서} / {사번}</p><p><a href="{설문URL}">설문 응답하기</a></p>');
    for (const id of expectedIds) sendParams.append('selectedIds', id);

    const sendRes = await fetch(`${BASE_URL}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: sendParams.toString(),
    });
    const sendHtml = await sendRes.text();
    if (!sendRes.ok) throw new Error('POST /send 실패: ' + sendHtml.slice(0, 500));

    if (!sendHtml.includes('성공 <b class="ok">4</b>')) {
      fail('발송 결과 페이지에 성공 4건이 표시되지 않음');
      console.log(sendHtml);
    } else {
      console.log('발송 결과 페이지 OK (성공 4건)');
    }

    // 6. 더미 SMTP 서버가 실제로 4건을 수신했는지 확인
    await new Promise((r) => setTimeout(r, 500));
    if (receivedMessages.length !== 4) {
      fail(`더미 SMTP 수신 건수 불일치. 기대: 4, 실제: ${receivedMessages.length}`);
    } else {
      console.log('더미 SMTP 수신 건수 OK: 4');
    }

    const expectedEmails = ['lee@company.com', 'kang@company.com', 'lim@company.com', 'oh@company.com'];
    const actualEmails = receivedMessages.map((m) => m.to[0]);
    if (JSON.stringify(actualEmails) !== JSON.stringify(expectedEmails)) {
      fail(`수신자 이메일 불일치. 기대: ${expectedEmails}, 실제: ${actualEmails}`);
    } else {
      console.log('수신자 이메일 OK:', actualEmails);
    }

    for (const msg of receivedMessages) {
      if (msg.from !== 'tester@example.com') fail(`발신자 주소 불일치: ${msg.from}`);
      if (!msg.raw.includes('forms.gle/test123')) fail('본문에 설문 URL이 포함되지 않음');
      if (!msg.raw.includes('Subject:')) fail('Subject 헤더가 없음');
    }
    console.log('메일 본문/제목/발신자 OK');

    // 7. CSV 다운로드 확인
    const downloadRes = await fetch(`${BASE_URL}/download/${runId}`);
    if (!downloadRes.ok) {
      fail('결과 CSV 다운로드 실패');
    } else {
      const csvText = await downloadRes.text();
      if (!csvText.includes('이영희') || !csvText.includes('success')) {
        fail('결과 CSV 내용이 예상과 다름');
      } else {
        console.log('결과 CSV 다운로드 OK');
      }
    }

    if (process.exitCode === 1) {
      console.log('\n===> 일부 테스트 실패');
    } else {
      console.log('\n===> 전체 테스트 통과');
    }
  } catch (err) {
    fail(err.message);
  } finally {
    child.kill();
    await new Promise((resolve) => smtpServer.close(resolve));
  }
}

main();
