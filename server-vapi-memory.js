require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');
const { generateLandingPage } = require('./generate-landing-page');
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
  customer.conversationSummary = buildConversationSummary(recentCalls);

  writeMemory(memory);
  console.log(`💾 Saved conversation for ${customerKey} (${customer.callHistory.length} total calls)`);
}

function buildConversationSummary(recentCalls) {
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
    path.join(__dirname, 'design-consultant-prompt.txt'),
    'utf8'
  );

  const customer = getCustomerHistory(normalized);

  let systemPrompt = basePrompt;
  let firstMessage = "Hey! Thanks for calling ClawVoice. I'm going to ask you a few quick questions so I can build you a landing page. Let's start — what's your business or project about?";

  if (customer && customer.callHistory.length > 0) {
    systemPrompt = `${basePrompt}\n\n---\n\n${customer.conversationSummary}`;
    firstMessage = "Welcome back! I remember what we talked about last time. Has anything changed with your landing page needs?";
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
  res.json({ status: 'ok', generating: true });

  // Run landing page generation in background
  try {
    console.log(`🧠 Generating landing page for ${normalized}...`);
    const html = await generateLandingPage(transcript);

    if (html) {
      const memory = readMemory();
      const cust = memory.customers[normalized];
      if (cust) {
        cust.generatedPage = {
          html,
          generated_at: new Date().toISOString(),
          calls_used: cust.callHistory.length
        };

        const recentCalls = cust.callHistory.slice(-3);
        cust.conversationSummary = buildConversationSummary(recentCalls);
        writeMemory(memory);
        console.log(`🎯 Landing page saved for ${normalized} (${html.length} chars)`);
      }
    }
  } catch (err) {
    console.error(`❌ Landing page generation error for ${normalized}:`, err.message);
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
    path.join(__dirname, 'design-consultant-prompt.txt'),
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
  let firstMessage = "Hey! Thanks for calling ClawVoice. I'm going to ask you a few quick questions so I can build you a landing page. Let's start — what's your business or project about?";

  if (!customer || customer.callHistory.length === 0) {
    console.log(`   🆕 NEW CALLER - no history`);
  } else {
    // RETURNING CALLER - Inject conversation history
    console.log(`   ✅ RETURNING CALLER - ${customer.callHistory.length} previous call(s)`);
    systemPrompt = `${fullPrompt}\n\n---\n\n${customer.conversationSummary}`;
    firstMessage = "Welcome back! I remember what we talked about last time. Has anything changed with your landing page needs?";
    console.log(`   💭 Injecting conversation history (${customer.conversationSummary.length} chars)`);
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

  // Run landing page generation in background (don't block the webhook response)
  try {
    console.log(`🧠 Generating landing page for ${customerKey}...`);
    const html = await generateLandingPage(parsedTranscript);

    if (html) {
      // Re-read memory (may have changed during async generation)
      const memory = readMemory();
      const cust = memory.customers[customerKey];
      if (cust) {
        cust.generatedPage = {
          html,
          generated_at: new Date().toISOString(),
          calls_used: cust.callHistory.length
        };

        // Rebuild conversation summary
        const recentCalls = cust.callHistory.slice(-3);
        cust.conversationSummary = buildConversationSummary(recentCalls);

        writeMemory(memory);
        console.log(`🎯 Landing page saved for ${customerKey} (${html.length} chars)`);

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
    console.error(`❌ Landing page generation error for ${customerKey}:`, err.message);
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

// API: View generated landing page metadata for a specific caller
app.get('/classification/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.status(404).json({ error: 'Customer not found' });
  }
  if (!customer.generatedPage) {
    return res.status(404).json({ error: 'No landing page generated yet — still processing' });
  }
  res.json({ generatedPage: customer.generatedPage });
});

// API: Preview generated landing page
app.get('/api/results/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.status(404).send('<h1>Not found</h1><p>No results found for this identifier.</p>');
  }
  if (!customer.generatedPage) {
    return res.status(404).send('<h1>Not ready yet</h1><p>Your landing page is still being generated. Please try again in a moment.</p>');
  }

  res.setHeader('Content-Type', 'text/html');
  res.send(customer.generatedPage.html);
});

// API: Download generated landing page as file
app.get('/api/download/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.status(404).json({ error: 'Customer not found' });
  }
  if (!customer.generatedPage) {
    return res.status(404).json({ error: 'No landing page generated yet' });
  }

  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Content-Disposition', 'attachment; filename="landing-page.html"');
  res.send(customer.generatedPage.html);
});

// API: Check if results are ready (for polling from landing page)
app.get('/api/results-status/:id', (req, res) => {
  const customer = getCustomerHistory(req.params.id);
  if (!customer) {
    return res.json({ ready: false, status: 'not_found' });
  }
  if (!customer.generatedPage) {
    return res.json({ ready: false, status: 'processing' });
  }
  res.json({ ready: true, status: 'complete' });
});

// API: Clear all memory (for testing)
app.delete('/memory', (req, res) => {
  writeMemory({ customers: {} });
  res.json({ message: 'Memory cleared' });
});

app.listen(port, () => {
  console.log('\n🚀 ClawVoice Voice Agent Server');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`📍 Server: http://localhost:${port}`);
  console.log(`🌐 Landing page: http://localhost:${port}/`);
  console.log(`⚙️  Config API: GET /api/config`);
  console.log(`📧 Register email: POST /api/register-email`);
  console.log(`🎯 Assistant webhook: POST /webhook/assistant-request`);
  console.log(`📝 End of call: POST /webhook/end-of-call-report`);
  console.log(`💬 Transcript: POST /webhook/transcript`);
  console.log(`💾 View memory: GET /memory/:key`);
  console.log(`🎯 View generated page: GET /classification/:id`);
  console.log(`📄 Preview page: GET /api/results/:id`);
  console.log(`⬇️  Download page: GET /api/download/:id`);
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
