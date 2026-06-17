const XLSX = require('xlsx');
const fs = require('fs');
const path = require('path');

// 컬럼 자동 감지에 사용할 키워드 (포함 여부로 매칭, 대소문자 무시)
const COLUMN_KEYWORDS = {
  employeeId: ['사원번호', '사번', '직번', 'employee', 'emp_id', 'empid'],
  name: ['이름', '성명', 'name'],
  department: ['부서', '소속', '팀', 'department', 'dept'],
  email: ['이메일', 'e-mail', 'email', '메일'],
};

// 조직도 파일 전용 파서 — 헤더 행을 동적으로 탐지하고 부서 계층을 단일 값으로 평탄화
const ORG_DEPT_COLS = ['부서1', '부서2', '부서3', '부서4', '부서5', '부서6', '부서7'];

function readOrgSheet(filePath) {
  const wb = XLSX.readFile(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const all = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

  // '사원번호' 셀이 있는 행을 헤더로 사용
  const headerRowIdx = all.findIndex((row) =>
    row.some((cell) => String(cell).trim() === '사원번호')
  );
  if (headerRowIdx === -1) {
    throw new Error('조직도 파일에서 "사원번호" 헤더를 찾을 수 없습니다. 파일을 확인해 주세요.');
  }

  const headers = all[headerRowIdx].map((h) => String(h).trim());
  const col = (name) => headers.indexOf(name);

  const idIdx = col('사원번호');
  const nameIdx = col('성명');
  const emailIdx = col('사내메일');
  const deptIndices = ORG_DEPT_COLS.map((c) => col(c)).filter((i) => i !== -1);

  const rows = [];
  for (let i = headerRowIdx + 1; i < all.length; i++) {
    const row = all[i];
    const id = normalizeId(row[idIdx]);
    if (!id) continue;

    // 부서1~7 중 비어있지 않은 값을 순서대로 이어붙여 전체 조직 경로 표시
    const dept = deptIndices
      .map((di) => String(row[di] || '').trim())
      .filter((v) => v)
      .join(' ');

    rows.push({
      employeeId: id,
      name: String(row[nameIdx] || '').trim(),
      department: dept,
      email: String(row[emailIdx] || '').trim(),
    });
  }

  return rows;
}

// 조직도 rows(이미 정규화됨)와 응답 rows를 비교하여 미응답자 추출
function findNonRespondentsFromOrg(orgRows, responseRows, responseMapping) {
  const respondedIds = new Set(
    responseRows
      .map((row) => normalizeId(row[responseMapping.employeeId]))
      .filter((id) => id !== '')
  );
  return orgRows.filter((r) => r.employeeId !== '' && !respondedIds.has(r.employeeId));
}

// Buffer(CSV/xlsx)를 파싱하여 헤더와 행 데이터를 반환 — 구글 시트 fetch 결과 처리에 사용
function readSheetFromBuffer(buffer) {
  // CSV는 UTF-8 문자열로 변환 후 파싱해야 한글이 정상 처리됨
  const wb = XLSX.read(buffer.toString('utf8'), { type: 'string' });
  const sheetName = wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  const headerRow = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })[0] || [];
  const headers = headerRow.map((h) => String(h).trim()).filter((h) => h !== '');
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  return { headers, rows };
}

// 엑셀(.xlsx) 또는 CSV 파일을 읽어 헤더와 행 데이터를 반환
function readSheet(filePath) {
  // CSV는 UTF-8로 읽어야 한글이 정상 처리됨
  const workbook =
    path.extname(filePath).toLowerCase() === '.csv'
      ? XLSX.read(fs.readFileSync(filePath, 'utf8'), { type: 'string' })
      : XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];

  const headerRow = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })[0] || [];
  const headers = headerRow.map((h) => String(h).trim()).filter((h) => h !== '');

  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  return { headers, rows };
}

// 헤더 목록에서 키워드와 일치하는 첫 번째 컬럼명을 찾음
function detectColumn(headers, keywords) {
  const lowerHeaders = headers.map((h) => String(h).toLowerCase());
  for (const keyword of keywords) {
    const idx = lowerHeaders.findIndex((h) => h.includes(keyword.toLowerCase()));
    if (idx !== -1) return headers[idx];
  }
  return headers[0] || '';
}

// 조직도/응답파일 헤더로부터 기본 컬럼 매핑(자동 감지) 생성
function detectOrgMapping(headers) {
  return {
    employeeId: detectColumn(headers, COLUMN_KEYWORDS.employeeId),
    name: detectColumn(headers, COLUMN_KEYWORDS.name),
    department: detectColumn(headers, COLUMN_KEYWORDS.department),
    email: detectColumn(headers, COLUMN_KEYWORDS.email),
  };
}

function detectResponseMapping(headers) {
  return {
    employeeId: detectColumn(headers, COLUMN_KEYWORDS.employeeId),
  };
}

// 사번 값을 비교 가능한 문자열로 정규화 (엑셀에서 숫자/소수점/공백 등으로 깨지는 경우 보정)
function normalizeId(value) {
  if (value === null || value === undefined) return '';
  let str = String(value).trim();
  if (/^\d+\.0+$/.test(str)) {
    str = str.split('.')[0];
  }
  return str;
}

// 조직도 중 응답파일 사번 목록에 없는 행(미응답자)만 추출
function findNonRespondents(orgRows, orgMapping, responseRows, responseMapping) {
  const respondedIds = new Set(
    responseRows
      .map((row) => normalizeId(row[responseMapping.employeeId]))
      .filter((id) => id !== '')
  );

  return orgRows
    .filter((row) => {
      const id = normalizeId(row[orgMapping.employeeId]);
      return id !== '' && !respondedIds.has(id);
    })
    .map((row) => ({
      employeeId: normalizeId(row[orgMapping.employeeId]),
      name: String(row[orgMapping.name] || '').trim(),
      department: String(row[orgMapping.department] || '').trim(),
      email: String(row[orgMapping.email] || '').trim(),
    }));
}

module.exports = {
  COLUMN_KEYWORDS,
  readSheet,
  readSheetFromBuffer,
  readOrgSheet,
  detectOrgMapping,
  detectResponseMapping,
  normalizeId,
  findNonRespondents,
  findNonRespondentsFromOrg,
};
