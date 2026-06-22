// 메일 제목/본문 기본 템플릿
// 사용 가능한 치환자: {이름} {부서} {사번} {시작일} {마감일} {설문URL}

const DEFAULT_SUBJECT = '[리마인드] AI 활용 현황 조사 응답 안내 (~{마감일}까지)';

const DEFAULT_BODY = `<div style="font-family:'Nanum Gothic',NanumGothic,나눔고딕; font-size:14px; color:rgb(34,34,34); line-height:1.5;">
  <div style="line-height:1.5;"><strong style="color:rgb(0,0,255);">※본 메일은 『메가스터디교육 임직원 AI 활용 현황 조사』 미응답자에게 발송되는 안내 메일입니다.</strong></div>
  <div style="line-height:1.5;"><br>안녕하세요.</div>
  <p style="margin:0 0 16px;line-height:1.5;">고등사업총괄 고등이러닝사업본부 서비스혁신부문 AI전략팀입니다.</p>
  <p style="margin:0 0 16px;line-height:1.5;">전사 임직원을 대상으로 진행 중인 AI 활용 현황 조사에 아직 응답하지 않으신 것으로 확인되어 재안내 드립니다.<br>응답 결과는 사내 AI 활용 현황 파악 및 지원 방향 수립을 위해 활용됩니다.</p>
  <p style="margin:0 0 4px;line-height:1.5;"><strong>■ 설문조사 기간</strong></p>
  <p style="margin:0 0 20px;padding-left:12px;line-height:1.5;">{시작일} <span style="background-color:rgb(255,255,0);"><strong><span style="color:rgb(255,0,0);">~ {마감일}까지</span></strong></span></p>
  <p style="margin:0 0 4px;line-height:1.5;"><strong>■ 응답 방법</strong></p>
  <p style="margin:0 0 20px;padding-left:12px;line-height:1.5;">아래 버튼을 클릭하여 응답해 주세요. (PC·모바일 모두 가능)</p>
  <p style="margin:0 0 4px;line-height:1.5;"><strong>■ 안내사항</strong></p>
  <p style="margin:0 0 16px;padding-left:12px;line-height:1.5;">· 응답 소요 시간: 약 10~15분</p>
  <p style="margin:0 0 32px;padding-left:12px;line-height:1.5;"><a href="{설문URL}" style="display:inline-block;padding:10px 28px;background:#2d6cdf;color:#fff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:bold;" target="_blank">설문 응답하기 →</a></p>
  <p style="margin:0 0 16px;line-height:1.5;">바쁘신 가운데에도 잠시 시간을 내어 참여해 주시면 감사하겠습니다.</p>
  <p style="margin:0 0 16px;line-height:1.5;">문의사항이 있으시면 AI전략팀으로 연락해 주시기 바랍니다.</p>
  <ul>
    <li style="line-height:1.5;">임이랑 팀장 ly2r999@megastudyedu.com (8274)</li>
    <li style="line-height:1.5;">최지석 사원 cis@megastudyedu.com (8347)</li>
  </ul>
  <p style="margin:0;line-height:1.5;"><br>감사합니다.</p>
</div>`;

module.exports = { DEFAULT_SUBJECT, DEFAULT_BODY };
