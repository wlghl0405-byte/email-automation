const nodemailer = require('nodemailer');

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
// onProgress(event): mail 이벤트({ type, sent, total, recipient, status, error })
//                    batch-pause 이벤트({ type, batchNum, totalBatches, pauseMs })
async function sendReminderEmails({
  transporter, recipients, subjectTemplate, bodyTemplate,
  surveyUrl, deadline, startDate,
  onProgress,
}) {
  const senderName = process.env.DOORAY_SENDER_NAME || '';
  const fromAddress = process.env.DOORAY_SMTP_USER;
  const from = senderName ? `"${senderName}" <${fromAddress}>` : fromAddress;
  const interval = Number(process.env.MAIL_SEND_INTERVAL_MS || 800);
  const batchSize = Number(process.env.MAIL_BATCH_SIZE || 100);
  const batchPauseMs = Number(process.env.MAIL_BATCH_PAUSE_MS || 30000);

  const results = [];

  for (let i = 0; i < recipients.length; i++) {
    const recipient = recipients[i];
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

    let status = 'success';
    let error = '';

    try {
      if (!recipient.email) throw new Error('이메일 주소가 없습니다');
      await transporter.sendMail({ from, to: recipient.email, subject, html });
    } catch (err) {
      status = 'fail';
      error = err.message;
    }

    results.push({ ...recipient, status, error });

    if (onProgress) {
      onProgress({ type: 'mail', sent: i + 1, total: recipients.length, recipient, status, error });
    }

    const isLast = i + 1 === recipients.length;
    if (!isLast) {
      const isLastInBatch = (i + 1) % batchSize === 0;
      if (isLastInBatch) {
        const batchNum = Math.floor((i + 1) / batchSize);
        const totalBatches = Math.ceil(recipients.length / batchSize);
        if (onProgress) {
          onProgress({ type: 'batch-pause', batchNum, totalBatches, pauseMs: batchPauseMs });
        }
        await new Promise((resolve) => setTimeout(resolve, batchPauseMs));
      } else if (interval > 0) {
        await new Promise((resolve) => setTimeout(resolve, interval));
      }
    }
  }

  return results;
}

module.exports = { createTransporter, applyPlaceholders, sendReminderEmails };
