const nodemailer = require('nodemailer');
const { getQuestDescription, getQuestNameFromKey } = require('./quest-descriptions');

let _transporter = null;

function getTransporter() {
  if (_transporter) return _transporter;

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log('📧 SMTP not configured — email delivery disabled');
    return null;
  }

  _transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: parseInt(process.env.SMTP_PORT || '587', 10) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });

  return _transporter;
}

function buildScoreBar(score, color) {
  const width = Math.max(score, 2);
  return `
    <div style="display:flex;align-items:center;margin-bottom:8px;">
      <div style="width:160px;font-size:14px;color:#333;">${getQuestNameFromKey(score.key || '')}</div>
      <div style="flex:1;background:#eee;border-radius:4px;height:20px;margin:0 10px;">
        <div style="width:${width}%;background:${color};border-radius:4px;height:20px;"></div>
      </div>
      <div style="width:40px;text-align:right;font-weight:bold;color:#333;">${score}%</div>
    </div>`;
}

function buildFactorList(factors, label) {
  if (!factors || factors.length === 0) return '';

  const items = factors
    .filter(f => f.intensity > 0)
    .slice(0, 5)
    .map(f => {
      const dots = f.intensity >= 1.0 ? '●●●' : f.intensity >= 0.67 ? '●●○' : '●○○';
      return `
      <tr>
        <td style="padding:6px 12px;border-bottom:1px solid #eee;color:#666;">${dots}</td>
        <td style="padding:6px 12px;border-bottom:1px solid #eee;">${f.name}</td>
        <td style="padding:6px 12px;border-bottom:1px solid #eee;color:#888;font-style:italic;font-size:13px;">"${f.quote}"</td>
      </tr>`;
    })
    .join('');

  return `
    <h3 style="color:#333;margin:24px 0 8px;">${label}</h3>
    <table style="width:100%;border-collapse:collapse;">
      <tbody>${items}</tbody>
    </table>`;
}

/**
 * Send the quest classification results to the user via email.
 * @param {string} toEmail - Recipient email address
 * @param {Object} classification - The quest classification object
 * @returns {Promise<boolean>} true if sent, false if skipped/failed
 */
async function sendResultsEmail(toEmail, classification) {
  const transporter = getTransporter();
  if (!transporter) return false;

  const quest = getQuestDescription(classification.primary_quest);
  if (!quest) {
    console.error(`❌ Unknown quest: ${classification.primary_quest}`);
    return false;
  }

  const scores = classification.quest_scores;
  const scoreEntries = [
    { key: 'get_out', label: 'Get Out', score: scores.get_out, color: '#E74C3C' },
    { key: 'regain_control', label: 'Regain Control', score: scores.regain_control, color: '#3498DB' },
    { key: 'regain_alignment', label: 'Regain Alignment', score: scores.regain_alignment, color: '#2ECC71' },
    { key: 'take_the_next_step', label: 'Take the Next Step', score: scores.take_the_next_step, color: '#F39C12' }
  ].sort((a, b) => b.score - a.score);

  const scoreBars = scoreEntries.map(e => `
    <div style="display:flex;align-items:center;margin-bottom:8px;">
      <div style="width:160px;font-size:14px;color:#333;">${e.label}</div>
      <div style="flex:1;background:#eee;border-radius:4px;height:20px;margin:0 10px;">
        <div style="width:${Math.max(e.score, 2)}%;background:${e.color};border-radius:4px;height:20px;"></div>
      </div>
      <div style="width:40px;text-align:right;font-weight:bold;color:#333;">${e.score}%</div>
    </div>`).join('');

  const secondaryNote = classification.secondary_quest
    ? `<p style="color:#666;font-size:14px;">You also show strong signals for <strong>${classification.secondary_quest}</strong> — this is common and means you have multiple motivations at play.</p>`
    : '';

  const pushFactors = buildFactorList(classification.push_factors, '🔴 What\'s Pushing You Away');
  const pullFactors = buildFactorList(classification.pull_factors, '🟢 What\'s Pulling You Forward');

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#333;">

  <div style="text-align:center;padding:30px 0;">
    <h1 style="color:#1a1a2e;margin:0;font-size:28px;">Job Moves</h1>
    <p style="color:#888;margin:4px 0 0;">Your Career Discovery Profile</p>
  </div>

  <div style="background:${quest.color}15;border-left:4px solid ${quest.color};padding:20px;border-radius:0 8px 8px 0;margin:20px 0;">
    <h2 style="color:${quest.color};margin:0 0 8px;">Your Quest: ${quest.name}</h2>
    <p style="color:#333;margin:0;font-size:16px;font-weight:500;">${quest.tagline}</p>
    <p style="color:#555;margin:12px 0 0;line-height:1.6;">${quest.description}</p>
  </div>

  ${secondaryNote}

  <h3 style="color:#333;margin:24px 0 12px;">Quest Scores</h3>
  <div style="background:#f9f9f9;padding:16px;border-radius:8px;">
    ${scoreBars}
  </div>

  ${pushFactors}
  ${pullFactors}

  <div style="background:#f0f4ff;padding:16px;border-radius:8px;margin:24px 0;">
    <h3 style="color:#1a1a2e;margin:0 0 8px;">Summary</h3>
    <p style="color:#555;line-height:1.6;margin:0;">${classification.narrative_summary || ''}</p>
  </div>

  <div style="text-align:center;padding:30px 0;color:#aaa;font-size:12px;">
    <p>This profile was generated by Job Moves based on your conversation.</p>
    <p>Questions? Reply to this email.</p>
  </div>

</body>
</html>`;

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: toEmail,
      subject: `Your Job Moves Career Profile — ${quest.name}`,
      html
    });
    console.log(`📧 Results email sent to ${toEmail}`);
    return true;
  } catch (err) {
    console.error(`❌ Failed to send email to ${toEmail}:`, err.message);
    return false;
  }
}

module.exports = { sendResultsEmail };
