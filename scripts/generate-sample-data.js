// 테스트용 더미 조직도 / 설문 응답 파일 생성
const XLSX = require('xlsx');
const fs = require('fs');
const path = require('path');

const SAMPLE_DIR = path.join(__dirname, '..', 'examples');
fs.mkdirSync(SAMPLE_DIR, { recursive: true });

const org = [
  ['사번', '이름', '부서', '이메일'],
  ['10001', '김철수', '개발팀', 'kim@company.com'],
  ['10002', '이영희', '개발팀', 'lee@company.com'],
  ['10003', '박민수', '마케팅팀', 'park@company.com'],
  ['10004', '최지우', '마케팅팀', 'choi@company.com'],
  ['10005', '정수진', '인사팀', 'jung@company.com'],
  ['10006', '강동원', '인사팀', 'kang@company.com'],
  ['10007', '윤서연', '영업팀', 'yoon@company.com'],
  ['10008', '임재현', '영업팀', 'lim@company.com'],
  ['10009', '한가은', '재무팀', 'han@company.com'],
  ['10010', '오민호', '재무팀', 'oh@company.com'],
];

const orgWb = XLSX.utils.book_new();
const orgWs = XLSX.utils.aoa_to_sheet(org);
XLSX.utils.book_append_sheet(orgWb, orgWs, '조직도');
XLSX.writeFile(orgWb, path.join(SAMPLE_DIR, 'org-chart.xlsx'));

// 응답자: 10001, 10003, 10004(소수점 표기), 10005, 10007, 10009
// => 미응답자: 10002, 10006, 10008, 10010 (4명)
const responses = [
  ['타임스탬프', '사번', '만족도'],
  ['2026-06-10 09:00', 10001, 4],
  ['2026-06-10 09:30', 10003, 5],
  ['2026-06-10 10:00', '10004.0', 3],
  ['2026-06-11 11:00', 10005, 4],
  ['2026-06-11 13:00', 10007, 5],
  ['2026-06-12 15:00', 10009, 2],
];

const respWb = XLSX.utils.book_new();
const respWs = XLSX.utils.aoa_to_sheet(responses);
XLSX.utils.book_append_sheet(respWb, respWs, '응답');
XLSX.writeFile(respWb, path.join(SAMPLE_DIR, 'responses.csv'), { bookType: 'csv' });

console.log('샘플 데이터 생성 완료:', SAMPLE_DIR);
console.log('예상 미응답자(4명): 10002 이영희, 10006 강동원, 10008 임재현, 10010 오민호');
