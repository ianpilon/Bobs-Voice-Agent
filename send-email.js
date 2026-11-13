const nodemailer = require('nodemailer');
const { getProjectDescription, getProjectNameFromKey } = require('./project-descriptions');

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
      <div style="width:160px;font-size:14px;color:#333;">${getProjectNameFromKey(score.key || '')}</div>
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
 * Send the project classification results to the user via email.
 * @param {string} toEmail - Recipient email address
 * @param {Object} classification - The project classification object
 * @returns {Promise<boolean>} true if sent, false if skipped/failed
 */
async function sendResultsEmail(toEmail, classification) {
  const transporter = getTransporter();
  if (!transporter) return false;

  const project = getProjectDescription(classification.primary_type);
  if (!project) {
    console.error(`❌ Unknown project type: ${classification.primary_type}`);
    return false;
  }

  const scores = classification.project_type_scores;
  const scoreEntries = [
    { key: 'new_build', label: 'New Build', score: scores.new_build, color: '#6C5CE7' },
    { key: 'redesign', label: 'Redesign', score: scores.redesign, color: '#E17055' },
    { key: 'fix_and_optimize', label: 'Fix & Optimize', score: scores.fix_and_optimize, color: '#00B894' },
    { key: 'scale_and_extend', label: 'Scale & Extend', score: scores.scale_and_extend, color: '#0984E3' }
  ].sort((a, b) => b.score - a.score);

  const scoreBars = scoreEntries.map(e => `
    <div style="display:flex;align-items:center;margin-bottom:8px;">
      <div style="width:160px;font-size:14px;color:#333;">${e.label}</div>
      <div style="flex:1;background:#eee;border-radius:4px;height:20px;margin:0 10px;">
        <div style="width:${Math.max(e.score, 2)}%;background:${e.color};border-radius:4px;height:20px;"></div>
      </div>
      <div style="width:40px;text-align:right;font-weight:bold;color:#333;">${e.score}%</div>
    </div>`).join('');

  const secondaryNote = classification.secondary_type
    ? `<p style="color:#666;font-size:14px;">You also show strong signals for <strong>${classification.secondary_type}</strong> — this is common and means your project has multiple dimensions.</p>`
    : '';

  const pushFactors = buildFactorList(classification.push_factors, "What's Driving This Project");
  const pullFactors = buildFactorList(classification.pull_factors, "What You're Looking For");

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#333;">

  <div style="text-align:center;padding:30px 0;">
    <h1 style="color:#2D3436;margin:0;font-size:28px;">ClawVoice</h1>
    <p style="color:#888;margin:4px 0 0;">Your Project Discovery Brief</p>
  </div>

  <div style="background:${project.color}15;border-left:4px solid ${project.color};padding:20px;border-radius:0 8px 8px 0;margin:20px 0;">
    <h2 style="color:${project.color};margin:0 0 8px;">Your Project Type: ${project.name}</h2>
    <p style="color:#333;margin:0;font-size:16px;font-weight:500;">${project.tagline}</p>
    <p style="color:#555;margin:12px 0 0;line-height:1.6;">${project.description}</p>
  </div>

  ${secondaryNote}

  <h3 style="color:#333;margin:24px 0 12px;">Project Type Scores</h3>
  <div style="background:#f9f9f9;padding:16px;border-radius:8px;">
    ${scoreBars}
  </div>

  ${pushFactors}
  ${pullFactors}

  <div style="background:#f0edfd;padding:16px;border-radius:8px;margin:24px 0;">
    <h3 style="color:#2D3436;margin:0 0 8px;">Summary</h3>
    <p style="color:#555;line-height:1.6;margin:0;">${classification.narrative_summary || ''}</p>
  </div>

  <div style="text-align:center;padding:30px 0;color:#aaa;font-size:12px;">
    <p>This brief was generated by ClawVoice based on your conversation.</p>
    <p>Questions? Reply to this email.</p>
  </div>

</body>
</html>`;

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to: toEmail,
      subject: `Your ClawVoice Project Brief — ${project.name}`,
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
