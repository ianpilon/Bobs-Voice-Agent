require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');
const { classifyQuest } = require('./classify-quest');
const { getQuestDescription } = require('./quest-descriptions');
// const { sendResultsEmail } = require('./send-email'); // Available if SMTP configured later

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Log all incoming requests
app.use((req, res, next) => {
  console.log(`\n📨 ${req.method} ${req.path}`);
  next();
});

const MEMORY_FILE = path.join(__dirname, 'vapi-memory.json');

// Initialize memory
if (!fs.existsSync(MEMORY_FILE)) {
  fs.writeFileSync(MEMORY_FILE, JSON.stringify({ customers: {} }, null, 2));
}

function readMemory() {
  return JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8'));
}

function writeMemory(data) {
  fs.writeFileSync(MEMORY_FILE, JSON.stringify(data, null, 2));
}

// --- Customer identity abstraction ---
// Customers can be keyed by phone number OR email address.
// For phone calls, key = phone number. For web calls, key = email.

function getCustomerByKey(key) {
  const memory = readMemory();
  return memory.customers[key] || null;
}

function getCustomerByEmail(email) {
  if (!email) return null;
  const normalized = email.toLowerCase().trim();
  const memory = readMemory();

  // Direct key match first
  if (memory.customers[normalized]) return memory.customers[normalized];

  // Scan for email field match (phone-keyed customer who later provided email)
  for (const customer of Object.values(memory.customers)) {
    if (customer.email && customer.email.toLowerCase() === normalized) {
      return customer;
    }
  }
  return null;
}

function getCustomerHistory(key) {
  // Try direct key match, then email scan
  return getCustomerByKey(key) || getCustomerByEmail(key);
}

function saveCallTranscript(customerKey, callId, transcript, metadata, extraFields = {}) {
  const memory = readMemory();

  if (!memory.customers[customerKey]) {
    memory.customers[customerKey] = {
      phone: extraFields.phone || (customerKey.startsWith('+') ? customerKey : null),
      email: extraFields.email || (!customerKey.startsWith('+') ? customerKey : null),
      firstCall: new Date().toISOString(),
      callHistory: [],
      conversationSummary: ''
    };
  }

  const customer = memory.customers[customerKey];

  // Merge in any extra fields (e.g. email discovered during phone call)
  if (extraFields.email && !customer.email) {
    customer.email = extraFields.email;
  }
  if (extraFields.phone && !customer.phone) {
    customer.phone = extraFields.phone;
  }

  customer.callHistory.push({
    callId,
    date: new Date().toISOString(),
    transcript,
    metadata
  });

  // Build a conversation summary from last 3 calls (or all if fewer than 3)
  const recentCalls = customer.callHistory.slice(-3);
  customer.conversationSummary = buildConversationSummary(recentCalls, customer.questClassification);

  writeMemory(memory);
  console.log(`💾 Saved conversation for ${customerKey} (${customer.callHistory.length} total calls)`);
}

function buildConversationSummary(recentCalls, questClassification) {
  if (recentCalls.length === 0) return '';

  let summary = `PREVIOUS CONVERSATION HISTORY:\n`;
  summary += `This caller has called ${recentCalls.length} time(s) before.\n\n`;

  recentCalls.forEach((call, index) => {
    const callDate = new Date(call.date).toLocaleDateString();
    summary += `Call ${index + 1} (${callDate}):\n`;

    // Include FULL transcript (both user and assistant messages) for complete context
    const fullConversation = call.transcript
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.message}`)
      .join('\n');

    // Add the call summary if available (Vapi provides this)
    if (call.metadata?.summary) {
      summary += `Summary: ${call.metadata.summary}\n\n`;
    }

    // Include transcript excerpt (truncate if too long, but keep more than 300 chars)
    const maxLength = 800;
    if (fullConversation.length > maxLength) {
      summary += fullConversation.substring(0, maxLength) + '...\n\n';
    } else {
      summary += fullConversation + '\n\n';
    }
  });

  // Inject quest classification data if available
  if (questClassification) {
    const scores = questClassification.quest_scores;
    summary += `\nQUEST CLASSIFICATION (from previous calls):\n`;
    summary += `Current assessment: Get Out (${scores.get_out}%), Regain Control (${scores.regain_control}%), Regain Alignment (${scores.regain_alignment}%), Take the Next Step (${scores.take_the_next_step}%)\n`;
    summary += `Primary quest: ${questClassification.primary_quest}\n`;
    if (questClassification.secondary_quest) {
      summary += `Secondary quest: ${questClassification.secondary_quest}\n`;
    }

    // Summarize key signals
    const topPush = (questClassification.push_factors || []).slice(0, 3);
    const topPull = (questClassification.pull_factors || []).slice(0, 3);
    if (topPush.length > 0) {
      summary += `Key push signals: ${topPush.map(f => f.name + ' (' + (f.intensity >= 0.67 ? 'strong' : 'moderate') + ')').join(', ')}\n`;
    }
    if (topPull.length > 0) {
      summary += `Key pull signals: ${topPull.map(f => f.name + ' (' + (f.intensity >= 0.67 ? 'strong' : 'moderate') + ')').join(', ')}\n`;
    }

    // Identify weak dimensions to probe
    const sortedQuests = Object.entries(scores).sort((a, b) => a[1] - b[1]);
    const weakest = sortedQuests[0];
    const questNameMap = {
      get_out: 'Get Out',
      regain_control: 'Regain Control',
      regain_alignment: 'Regain Alignment',
      take_the_next_step: 'Take the Next Step'
    };
    summary += `Weakest dimension: ${questNameMap[weakest[0]]} (${weakest[1]}%) — needs more exploration\n`;
    summary += `INSTRUCTION: Focus this call on exploring dimensions with weak or missing signal. Do NOT re-ask questions the caller has already clearly answered.\n\n`;
  }

  summary += `IMPORTANT: Reference specific details from the previous conversation history above. The caller expects you to remember what they shared.\n`;

  return summary;
}

// --- API Endpoints ---

// Config endpoint for the web SDK
app.get('/api/config', (req, res) => {
  res.json({
    publicKey: process.env.VAPI_PUBLIC_KEY || '',
    assistantId: process.env.VAPI_ASSISTANT_ID || '',
    phoneNumber: process.env.VAPI_PHONE_NUMBER || ''
  });
});

// Returns full assistant config for web calls (so the prompt is injected client-side
// without needing Vapi to reach our server via webhook)
app.get('/api/web-assistant', (req, res) => {
  const email = req.query.email;
  if (!email) return res.status(400).json({ error: 'email query param required' });

  const normalized = email.toLowerCase().trim();

  // Load base prompt (no phone-email-addendum for web calls)
  const basePrompt = fs.readFileSync(
    path.join(__dirname, 'job-moves-prompt.txt'),
    'utf8'
  );

  const customer = getCustomerHistory(normalized);

  let systemPrompt = basePrompt;
  let firstMessage = "Thanks for calling Job Moves. I'd love to understand what's going on with your career right now. There are no right or wrong answers — I just want to hear your story in your own words.";

  if (customer && customer.callHistory.length > 0) {
    systemPrompt = `${basePrompt}\n\n---\n\n${customer.conversationSummary}`;
    firstMessage = "Welcome back to Job Moves! I remember our last conversation. I'd love to pick up where we left off and dig a bit deeper.";
  }

  res.json({
    firstMessage,
    model: {
      provider: "openai",
      model: "gpt-4",
      temperature: 0.7,
      messages: [{ role: "system", content: systemPrompt }]
    },
    recordingEnabled: true,
    transcriber: {
      provider: "deepgram",
      model: "nova-2",
      language: "en"
    },
    endCallPhrases: ["goodbye", "bye", "talk to you later", "gotta go", "have to go"],
    maxDurationSeconds: 1800,
    backgroundSound: "off",
    backchannelingEnabled: true,
    backgroundDenoisingEnabled: true
  });
});

// Web call: receive transcript from browser (bypasses webhook — no ngrok needed)
app.post('/api/web-call-end', async (req, res) => {
  const { email, transcript } = req.body;

  if (!email || !transcript || !Array.isArray(transcript)) {
    return res.status(400).json({ error: 'email and transcript array required' });
  }

  const normalized = email.toLowerCase().trim();
  console.log(`\n🌐 Web call ended for ${normalized} (${transcript.length} messages)`);

  // Save transcript
  const callId = 'web-' + Date.now();
  saveCallTranscript(normalized, callId, transcript, {
    duration: null,
    endedReason: 'web-call-end',
    cost: null,
    summary: ''
  }, { email: normalized });

  // Respond immediately
  res.json({ status: 'ok', classifying: true });

  // Run classification in background
  try {
    const customer = getCustomerHistory(normalized);
    const previousClassification = customer?.questClassification || null;

    console.log(`🧠 Running quest classification for ${normalized}...`);
    const classification = await classifyQuest(transcript, previousClassification);

    if (classification) {
      const memory = readMemory();
      const cust = memory.customers[normalized];
      if (cust) {
        const lastCall = cust.callHistory[cust.callHistory.length - 1];
        if (lastCall) {
          lastCall.metadata.questClassification = {
            quest_scores: classification.quest_scores,
            primary_quest: classification.primary_quest,
            confidence: classification.confidence
          };
        }

        cust.questClassification = {
          quest_scores: classification.quest_scores,
          primary_quest: classification.primary_quest,
          secondary_quest: classification.secondary_quest,
          push_factors: classification.push_factors,
          pull_factors: classification.pull_factors,
          narrative_summary: classification.narrative_summary,
          confidence: classification.confidence,
          confidence_notes: classification.confidence_notes,
          last_updated: new Date().toISOString(),
          calls_analyzed: cust.callHistory.length
        };

        const recentCalls = cust.callHistory.slice(-3);
        cust.conversationSummary = buildConversationSummary(recentCalls, cust.questClassification);
        writeMemory(memory);
        console.log(`🎯 Quest classification saved for ${normalized}: ${classification.primary_quest} (${classification.confidence})`);
      }
    }
  } catch (err) {
    console.error(`❌ Classification error for ${normalized}:`, err.message);
  }
});

// Register email before starting a web call
app.post('/api/register-email', (req, res) => {
  const { email } = req.body;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  const normalized = email.toLowerCase().trim();

  // Check if customer already exists
  const existing = getCustomerByEmail(normalized);
  if (existing) {
    console.log(`📧 Returning web user: ${normalized}`);
    return res.json({ status: 'ok', returning: true });
  }

  // Pre-create a customer record keyed by email
  const memory = readMemory();
  memory.customers[normalized] = {
    phone: null,
    email: normalized,
    firstCall: new Date().toISOString(),
    callHistory: [],
    conversationSummary: ''
  };
  writeMemory(memory);
  console.log(`📧 Registered new web user: ${normalized}`);
  res.json({ status: 'ok', returning: false });
});

// Universal webhook handler - handles ALL Vapi server messages
app.post('/webhook/assistant-request', async (req, res) => {
  const messageType = req.body.message?.type || req.body.type;

  // Route to appropriate handler based on message type
  if (messageType === 'end-of-call-report') {
    return handleEndOfCall(req, res);
  } else if (messageType === 'transcript') {
    return handleTranscript(req, res);
  } else if (messageType === 'assistant-request') {
    return handleAssistantRequest(req, res);
  }

  // Unknown message type
  console.log(`⚠️  Unknown message type: ${messageType}`);
  return res.sendStatus(200);
});

// Handle assistant-request webhook
async function handleAssistantRequest(req, res) {
  // Log the full payload to understand Vapi's structure
  console.log('\n🔍 DEBUG: Full webhook payload:');
  console.log(JSON.stringify(req.body, null, 2));

  // Extract phone number from the webhook payload
  const phoneNumber = req.body.message?.call?.customer?.number ||
                     req.body.message?.customer?.number ||
                     req.body.call?.customer?.number;

  // Extract email from assistantOverrides (web calls set this)
  const call = req.body.message?.call || req.body.call || {};
  const email = call.assistantOverrides?.variableValues?.email || null;

  const isWebCall = !phoneNumber && !!email;
  const customerKey = isWebCall ? email.toLowerCase().trim() : phoneNumber;

  console.log(`\n📞 Incoming call — ${isWebCall ? 'WEB' : 'PHONE'}`);
  console.log(`   Key: ${customerKey}`);

  // Load base prompt
  const basePrompt = fs.readFileSync(
    path.join(__dirname, 'job-moves-prompt.txt'),
    'utf8'
  );

  // For phone calls, append the email-collection addendum
  let fullPrompt = basePrompt;
  if (!isWebCall) {
    try {
      const addendum = fs.readFileSync(
        path.join(__dirname, 'phone-email-addendum.txt'),
        'utf8'
      );
      fullPrompt = basePrompt + '\n\n---\n\n' + addendum;
    } catch (e) {
      console.log('   ⚠️  phone-email-addendum.txt not found, skipping');
    }
  }

  // Check if this customer has previous conversation history
  const customer = getCustomerHistory(customerKey);

  let systemPrompt = fullPrompt;
  let firstMessage = "Thanks for calling Job Moves. I'd love to understand what's going on with your career right now. There are no right or wrong answers — I just want to hear your story in your own words.";

  if (!customer || customer.callHistory.length === 0) {
    console.log(`   🆕 NEW CALLER - no history`);
  } else {
    // RETURNING CALLER - Inject conversation history + quest classification
    console.log(`   ✅ RETURNING CALLER - ${customer.callHistory.length} previous call(s)`);
    systemPrompt = `${fullPrompt}\n\n---\n\n${customer.conversationSummary}`;
    firstMessage = "Welcome back to Job Moves! I remember our last conversation. I'd love to pick up where we left off and dig a bit deeper.";
    console.log(`   💭 Injecting conversation history (${customer.conversationSummary.length} chars)`);
    if (customer.questClassification) {
      console.log(`   🎯 Quest: ${customer.questClassification.primary_quest} (${customer.questClassification.confidence})`);
    }
  }

  // Return assistant configuration
  return res.json({
    assistant: {
      firstMessage: firstMessage,
      model: {
        provider: "openai",
        model: "gpt-4",
        temperature: 0.7,
        messages: [
          {
            role: "system",
            content: systemPrompt
          }
        ]
      },
      recordingEnabled: true,
      transcriber: {
        provider: "deepgram",
        model: "nova-2",
        language: "en"
      },
      endCallPhrases: ["goodbye", "bye", "talk to you later", "gotta go", "have to go"],
      maxDurationSeconds: 1800,
      backgroundSound: "off",
      backchannelingEnabled: true,
      backgroundDenoisingEnabled: true,
      serverMessages: ["end-of-call-report", "transcript"]
    }
  });
}

// Extract email address from transcript text
function extractEmailFromTranscript(messages) {
  const fullText = messages.map(m => m.message || m.content || '').join(' ');

  // Match common email patterns in spoken text
  // People might say "john dot smith at gmail dot com" or "john.smith@gmail.com"
  const directMatch = fullText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (directMatch) return directMatch[0].toLowerCase();

  // Try to parse spoken email: "j o h n dot smith at gmail dot com"
  const spokenPattern = fullText.match(/([a-zA-Z0-9\s]+)\s+at\s+([a-zA-Z0-9\s]+)\s+dot\s+([a-zA-Z]{2,})/i);
  if (spokenPattern) {
    const local = spokenPattern[1].replace(/\s+/g, '').replace(/dot/gi, '.');
    const domain = spokenPattern[2].replace(/\s+/g, '').replace(/dot/gi, '.');
    const tld = spokenPattern[3].replace(/\s+/g, '');
    const candidate = `${local}@${domain}.${tld}`.toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) return candidate;
  }

  return null;
}

// Handle end-of-call webhook
async function handleEndOfCall(req, res) {
  console.log('\n🔍 DEBUG: End-of-call payload:');
  console.log(JSON.stringify(req.body, null, 2));

  const message = req.body.message || req.body;
  const call = message.call;
  const artifact = message.artifact;
  const phoneNumber = call?.customer?.number;

  // Check for web call email
  const email = call?.assistantOverrides?.variableValues?.email || null;
  const isWebCall = !phoneNumber && !!email;
  const customerKey = isWebCall ? email.toLowerCase().trim() : phoneNumber;

  console.log(`\n📞 Call ended: ${call?.id}`);
  console.log(`   Customer key: ${customerKey} (${isWebCall ? 'web' : 'phone'})`);
  console.log(`   Duration: ${call?.endedReason}`);

  if (!customerKey || !artifact?.transcript) {
    console.log('   ⚠️  No customer key or transcript - skipping save');
    return res.sendStatus(200);
  }

  // Parse transcript from artifact.messages (Vapi's actual format)
  const messages = artifact.messagesOpenAIFormatted || artifact.messages || [];
  const parsedTranscript = messages
    .filter(m => m.role !== 'system')
    .map(m => ({
      role: m.role,
      message: m.content || m.message
    }));

  // Save the conversation
  saveCallTranscript(customerKey, call.id, parsedTranscript, {
    duration: call.duration,
    endedReason: call.endedReason,
    cost: call.cost,
    summary: message.summary || ''
  }, {
    phone: phoneNumber || null,
    email: email || null
  });

  // Respond immediately — classification runs async in background
  res.sendStatus(200);

  // Run quest classification in background (don't block the webhook response)
  try {
    const customer = getCustomerHistory(customerKey);
    const previousClassification = customer?.questClassification || null;

    console.log(`🧠 Running quest classification for ${customerKey}...`);
    const classification = await classifyQuest(parsedTranscript, previousClassification);

    if (classification) {
      // Re-read memory (may have changed during async classification)
      const memory = readMemory();
      const cust = memory.customers[customerKey];
      if (cust) {
        // Store per-call classification snapshot
        const lastCall = cust.callHistory[cust.callHistory.length - 1];
        if (lastCall) {
          lastCall.metadata.questClassification = {
            quest_scores: classification.quest_scores,
            primary_quest: classification.primary_quest,
            confidence: classification.confidence
          };
        }

        // Store cumulative classification at top level
        cust.questClassification = {
          quest_scores: classification.quest_scores,
          primary_quest: classification.primary_quest,
          secondary_quest: classification.secondary_quest,
          push_factors: classification.push_factors,
          pull_factors: classification.pull_factors,
          narrative_summary: classification.narrative_summary,
          confidence: classification.confidence,
          confidence_notes: classification.confidence_notes,
          last_updated: new Date().toISOString(),
          calls_analyzed: cust.callHistory.length
        };

        // Rebuild conversation summary with new classification
        const recentCalls = cust.callHistory.slice(-3);
        cust.conversationSummary = buildConversationSummary(recentCalls, cust.questClassification);

        writeMemory(memory);
        console.log(`🎯 Quest classification saved for ${customerKey}: ${classification.primary_quest} (${classification.confidence})`);

        // For phone calls, try to extract email from transcript and store it
        if (phoneNumber && !cust.email) {
          const extractedEmail = extractEmailFromTranscript(parsedTranscript);
          if (extractedEmail) {
            cust.email = extractedEmail;
            writeMemory(memory);
            console.log(`📧 Extracted email from phone transcript: ${extractedEmail}`);
          }
        }
      }
    }
  } catch (err) {
    console.error(`❌ Background classification error for ${customerKey}:`, err.message);
  }
}

// Handle transcript updates
function handleTranscript(req, res) {
  const message = req.body.message || req.body;
  const transcript = message.transcript;
  const role = transcript?.role === 'user' ? '👤 User' : '🤖 Assistant';
  console.log(`   ${role}: ${transcript?.text || transcript?.transcript}`);
  return res.sendStatus(200);
}

// Keep legacy endpoints for compatibility
app.post('/webhook/end-of-call-report', handleEndOfCall);
app.post('/webhook/transcript', handleTranscript);

// API: View customer memory
app.get('/memory/:key?', (req, res) => {
  const memory = readMemory();
  if (req.params.key) {
    const customer = getCustomerHistory(req.params.key);
    return customer ? res.json(customer) : res.status(404).json({ error: 'Not found' });
  }
  res.json(memory);
});

// API: View quest classification for a specific caller (by phone or email)
app.get('/classification/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.status(404).json({ error: 'Customer not found' });
  }
  if (!customer.questClassification) {
    return res.status(404).json({ error: 'No quest classification yet — call has not been analyzed' });
  }
  res.json({
    phone: customer.phone || null,
    email: customer.email || null,
    callsAnalyzed: customer.questClassification.calls_analyzed,
    lastUpdated: customer.questClassification.last_updated,
    classification: customer.questClassification
  });
});

// API: Downloadable results page (styled HTML)
app.get('/api/results/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.status(404).send('<h1>Not found</h1><p>No results found for this identifier.</p>');
  }
  if (!customer.questClassification) {
    return res.status(404).send('<h1>Not ready yet</h1><p>Your results are still being processed. Please try again in a moment.</p>');
  }

  const c = customer.questClassification;
  const quest = getQuestDescription(c.primary_quest) || { name: c.primary_quest, tagline: '', description: '', color: '#666' };

  const scores = c.quest_scores;
  const scoreEntries = [
    { label: 'Get Out', score: scores.get_out, color: '#E74C3C' },
    { label: 'Regain Control', score: scores.regain_control, color: '#3498DB' },
    { label: 'Regain Alignment', score: scores.regain_alignment, color: '#2ECC71' },
    { label: 'Take the Next Step', score: scores.take_the_next_step, color: '#F39C12' }
  ].sort((a, b) => b.score - a.score);

  const scoreBars = scoreEntries.map(e => `
    <div style="display:flex;align-items:center;margin-bottom:10px;">
      <div style="width:170px;font-size:14px;color:#333;font-weight:500;">${e.label}</div>
      <div style="flex:1;background:#eee;border-radius:6px;height:22px;margin:0 12px;">
        <div style="width:${Math.max(e.score, 2)}%;background:${e.color};border-radius:6px;height:22px;transition:width 0.5s;"></div>
      </div>
      <div style="width:45px;text-align:right;font-weight:700;color:#333;">${e.score}%</div>
    </div>`).join('');

  function buildFactors(factors, title, icon) {
    if (!factors || factors.length === 0) return '';
    const rows = factors.filter(f => f.intensity > 0).slice(0, 5).map(f => {
      const dots = f.intensity >= 1.0 ? '\u25CF\u25CF\u25CF' : f.intensity >= 0.67 ? '\u25CF\u25CF\u25CB' : '\u25CF\u25CB\u25CB';
      return `<tr>
        <td style="padding:8px 12px;border-bottom:1px solid #f0f0f0;color:#888;font-size:15px;letter-spacing:2px;">${dots}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #f0f0f0;font-weight:500;">${f.name}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #f0f0f0;color:#888;font-style:italic;font-size:13px;">"${f.quote}"</td>
      </tr>`;
    }).join('');
    return `<h3 style="color:#333;margin:28px 0 10px;">${icon} ${title}</h3>
      <table style="width:100%;border-collapse:collapse;"><tbody>${rows}</tbody></table>`;
  }

  const secondaryNote = c.secondary_quest
    ? `<p style="color:#666;font-size:15px;margin:16px 0;">You also show strong signals for <strong>${c.secondary_quest}</strong> — this is common and means you have multiple motivations at play.</p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your Job Moves Career Profile</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 700px; margin: 0 auto; padding: 32px 20px; color: #333; background: #f9f9fb; }
    @media print { body { background: white; padding: 0; } .no-print { display: none !important; } }
  </style>
</head>
<body>

  <div class="no-print" style="text-align:right;margin-bottom:16px;">
    <button onclick="window.print()" style="padding:10px 20px;background:#6C5CE7;color:white;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;">Print / Save as PDF</button>
  </div>

  <div style="text-align:center;padding:24px 0;">
    <h1 style="color:#1a1a2e;font-size:30px;">Job Moves</h1>
    <p style="color:#888;margin-top:4px;">Your Career Discovery Profile</p>
  </div>

  <div style="background:${quest.color}15;border-left:4px solid ${quest.color};padding:24px;border-radius:0 12px 12px 0;margin:20px 0;">
    <h2 style="color:${quest.color};margin:0 0 8px;font-size:24px;">Your Quest: ${quest.name}</h2>
    <p style="color:#333;margin:0;font-size:17px;font-weight:500;">${quest.tagline}</p>
    <p style="color:#555;margin:14px 0 0;line-height:1.7;">${quest.description}</p>
  </div>

  ${secondaryNote}

  <h3 style="color:#333;margin:28px 0 14px;">Quest Scores</h3>
  <div style="background:white;padding:20px;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,0.06);">
    ${scoreBars}
  </div>

  ${buildFactors(c.push_factors, "What's Pushing You Away", "\uD83D\uDD34")}
  ${buildFactors(c.pull_factors, "What's Pulling You Forward", "\uD83D\uDFE2")}

  <div style="background:white;padding:20px;border-radius:12px;margin:28px 0;box-shadow:0 1px 4px rgba(0,0,0,0.06);">
    <h3 style="color:#1a1a2e;margin:0 0 10px;">Summary</h3>
    <p style="color:#555;line-height:1.7;margin:0;">${c.narrative_summary || ''}</p>
  </div>

  <div style="text-align:center;padding:24px 0;color:#bbb;font-size:12px;">
    <p>Generated by Job Moves on ${new Date(c.last_updated).toLocaleDateString()}</p>
  </div>

</body>
</html>`;

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// API: Check if results are ready (for polling from landing page)
app.get('/api/results-status/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.json({ ready: false, status: 'not_found' });
  }
  if (!customer.questClassification) {
    return res.json({ ready: false, status: 'processing' });
  }
  res.json({ ready: true, status: 'complete', quest: customer.questClassification.primary_quest });
});

// API: Clear all memory (for testing)
app.delete('/memory', (req, res) => {
  writeMemory({ customers: {} });
  res.json({ message: 'Memory cleared' });
});

app.listen(port, () => {
  console.log('\n🚀 Job Moves Voice Agent Server');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`📍 Server: http://localhost:${port}`);
  console.log(`🌐 Landing page: http://localhost:${port}/`);
  console.log(`⚙️  Config API: GET /api/config`);
  console.log(`📧 Register email: POST /api/register-email`);
  console.log(`🎯 Assistant webhook: POST /webhook/assistant-request`);
  console.log(`📝 End of call: POST /webhook/end-of-call-report`);
  console.log(`💬 Transcript: POST /webhook/transcript`);
  console.log(`💾 View memory: GET /memory/:key`);
  console.log(`🎯 View classification: GET /classification/:id`);
  console.log(`🗑️  Clear memory: DELETE /memory`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`🔑 OpenAI API Key: ${process.env.OPENAI_API_KEY ? 'configured' : '⚠️  NOT SET — classification will be skipped'}`);
  console.log(`🌐 Vapi Public Key: ${process.env.VAPI_PUBLIC_KEY ? 'configured' : '⚠️  NOT SET — web calls disabled'}`);
  console.log('\n📋 Next Steps:');
  console.log('   1. Open http://localhost:3000 for the landing page');
  console.log('   2. Run ngrok: ngrok http 3000');
  console.log('   3. Update Vapi assistant with webhook URLs:');
  console.log('      - Server URL: https://your-ngrok-url/webhook/assistant-request');
  console.log('   4. Set VAPI_PUBLIC_KEY and VAPI_ASSISTANT_ID in .env for web calls\n');
});
