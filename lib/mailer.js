const nodemailer = require('nodemailer');

// .env의 두레이 SMTP 설정으로 transporter 생성
function createTransporter() {
  return nodemailer.createTransport({
    host: process.env.DOORAY_SMTP_HOST,
    port: Number(process.env.DOORAY_SMTP_PORT || 465),
    secure: process.env.DOORAY_SMTP_SECURE !== 'false',
    auth: {
      user: process.env.DOORAY_SMTP_USER,
      pass: process.env.DOORAY_SMTP_PASSWORD,
    },
    connectionTimeout: 10000,
    socketTimeout: 15000,
  });
}

// {이름} {부서} {사번} {마감일} {설문URL} 같은 치환자를 실제 값으로 교체
function applyPlaceholders(template, data) {
  return template.replace(/\{(\S+?)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(data, key) ? data[key] : match
  ));
}

// recipients: [{ employeeId, name, department, email }]
// 반환: 각 수신자별 발송 결과 [{ ...recipient, status: 'success'|'fail', error }]
async function sendReminderEmails({ transporter, recipients, subjectTemplate, bodyTemplate, surveyUrl, deadline, startDate }) {
  const senderName = process.env.DOORAY_SENDER_NAME || '';
  const fromAddress = process.env.DOORAY_SMTP_USER;
  const from = senderName ? `"${senderName}" <${fromAddress}>` : fromAddress;
  const interval = Number(process.env.MAIL_SEND_INTERVAL_MS || 800);

  const results = [];

  for (const recipient of recipients) {
    const placeholders = {
      이름: recipient.name || '',
      부서: recipient.department || '',
      사번: recipient.employeeId || '',
      시작일: startDate || '',
      마감일: deadline || '',
      설문URL: surveyUrl || '',
    };

    const subject = applyPlaceholders(subjectTemplate, placeholders);
    const html = applyPlaceholders(bodyTemplate, placeholders);

    try {
      if (!recipient.email) {
        throw new Error('이메일 주소가 없습니다');
      }
      await transporter.sendMail({ from, to: recipient.email, subject, html });
      results.push({ ...recipient, status: 'success', error: '' });
    } catch (err) {
      results.push({ ...recipient, status: 'fail', error: err.message });
    }

    if (interval > 0) {
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
  }

  return results;
}

module.exports = { createTransporter, applyPlaceholders, sendReminderEmails };
