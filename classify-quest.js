const OpenAI = require('openai');

let _openai = null;
function getOpenAI() {
  if (!_openai) {
    _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return _openai;
}

const ANALYSIS_PROMPT = `You are a career assessment analyst. You will be given a transcript of a conversation between an AI interviewer and a person who is thinking about (or reflecting on) a job change. Your task is to analyze the transcript and classify the person into the Job Moves "quest for progress" framework.

## The Four Quests

**Quest 1: Get Out**
People on this quest are looking for a hard reset. They're willing to make dramatic changes — moving cities, switching fields, taking risks. They have an urgent need for change that outweighs everything else. They don't care much about what others think. Anything would be better than staying.

**Quest 2: Regain Control**
People on this quest feel overwhelmed — at work, at home, or both. They want more freedom in how they allocate their time and energy. They're often willing to give up prestige or take a pay cut for sustainability. They won't take a step backward or switch career paths entirely — the problem isn't the work itself, it's the sustainability.

**Quest 3: Regain Alignment**
People on this quest have what looks like a "good" job but don't feel sufficiently valued. They want their skills, experience, and expertise to be trusted, appreciated, and acknowledged. They're often bored, can't see a growth path, or feel their current job is beneath them. They gravitate toward finding work they know they can do well.

**Quest 4: Take the Next Step**
People on this quest have reached a personal or professional milestone — finished school, got married, completed a certification, had a child, achieved a goal. They're looking to take the next step, assume more responsibility, support themselves or others. Unlike the other quests, they're not necessarily reacting to a bad situation — they're proactively seeking growth and may leap into a stretch role.

## Analysis Instructions

### Step 1: Extract Push Factors
Read through the transcript and identify every reason the person mentions for wanting to leave or being dissatisfied with their current/past role. Map each to the corresponding push factor:

| ID | Push Factor | Quest Loading |
|----|-------------|---------------|
| P1 | Don't respect or trust the people I work with | Get Out |
| P2 | Work has little or no impact on company, world, or my life | Regain Alignment |
| P3 | The way I'm managed day-to-day is wearing me down | Regain Control |
| P4 | Current company is struggling, end feels near | Get Out |
| P5 | New manager, feel like starting over | Get Out |
| P6 | Feel disrespected or not trusted | Regain Alignment |
| P7 | Reached a personal milestone in life | Take the Next Step |
| P8 | Reached a milestone in job or career | Take the Next Step |
| P9 | Work dominates my life, sacrifice self/family | Regain Control |
| P10 | Trusted advisor/mentor guides me toward next step | Take the Next Step |
| P11 | Challenged beyond my skills, logic, or ethics | Get Out |
| P12 | Don't feel challenged, bored in current work | Regain Alignment |
| P13 | Can't see where to go or how to grow | Regain Alignment |
| P14 | Been on my own, ignored, unsupported for a long time | Regain Alignment |

### Step 2: Extract Pull Factors
Identify everything the person says they're looking for, hoping for, or wanting in a next role:

| ID | Pull Factor | Quest Loading |
|----|-------------|---------------|
| L1 | More time to spend with others outside work | Regain Control |
| L2 | Values and beliefs align with company/people | Regain Alignment |
| L3 | Job fits into existing personal life | Regain Control |
| L4 | Reset my life and start over | Get Out |
| L5 | Acquire skills to advance career (stepping stones) | Take the Next Step |
| L6 | Be acknowledged, respected, and trusted | Regain Alignment |
| L7 | Employer values my experience and credentials | Regain Alignment |
| L8 | Job is a step forward, for me and in others' view | Take the Next Step |
| L9 | Freedom and flexibility to do my best work | Regain Control |
| L10 | Recognized for my work's impact | Regain Alignment |
| L11 | Supportive boss who guides me, provides feedback | Take the Next Step |
| L12 | Part of a tight-knit team/community | Regain Alignment |
| L13 | Be challenged, grow, reach full potential | Take the Next Step |
| L14 | Job I know I can do, feel at ease | Regain Control |
| L15 | Support my growing personal responsibilities | Take the Next Step |
| L16 | Have more time for me | Regain Control |

### Step 3: Score Each Factor
For each of the 30 factors, assign an intensity score:

| Observation | Score |
|---|---|
| Not mentioned at all, even when the topic was explored | 0.0 |
| Mentioned briefly, in passing, not a focus | 0.33 |
| Stated clearly as a reason or motivation | 0.67 |
| Expressed with strong emotion, repeated, or emphasized as a primary driver | 1.0 |

### Step 4: Calculate Base Quest Scores

**Get Out** = (P1 + P4 + P5 + P11 + L4) / 5 x 100

**Regain Control** = (P3 + P9 + L1 + L3 + L9 + L14 + L16) / 7 x 100

**Regain Alignment** = (P2 + P6 + P12 + P13 + P14 + L2 + L6 + L7 + L10 + L12) / 10 x 100

**Take the Next Step** = (P7 + P8 + P10 + L5 + L8 + L11 + L13 + L15) / 8 x 100

### Step 5: Apply Differentiator Bonuses

Look for responses to these three differentiator questions in the transcript. For each one, add +10% to the quest it most clearly indicates:

**Tradeoff question** (speed vs. fit):
- "Get out fast / anything is better" -> +10% Get Out
- "Need the right fit but can't sustain this" -> +10% Regain Control
- "I'll wait for somewhere I'm truly valued" -> +10% Regain Alignment
- "Not in a rush, looking for the right growth opportunity" -> +10% Take the Next Step

**Risk appetite question** (how big a change):
- "Anything — new city, new field, don't care" -> +10% Get Out
- "Pay cut for better hours/less stress" -> +10% Regain Control
- "Lateral is fine if I'm valued and doing meaningful work" -> +10% Regain Alignment
- "Step up, even if it's a stretch" -> +10% Take the Next Step

**Reflection question** (one thing different in a year):
- "I'm somewhere else, anywhere else" -> +10% Get Out
- "I have my life back, not drowning" -> +10% Regain Control
- "I'm respected, my work matters" -> +10% Regain Alignment
- "I've grown, doing bigger things" -> +10% Take the Next Step

Cap all final scores at 100%.

### Step 6: Produce the Output

You MUST output ONLY valid JSON (no markdown fences, no commentary) in this exact structure:

{
  "quest_scores": {
    "get_out": <number 0-100>,
    "regain_control": <number 0-100>,
    "regain_alignment": <number 0-100>,
    "take_the_next_step": <number 0-100>
  },
  "primary_quest": "<quest name>",
  "secondary_quest": "<quest name or null if no other quest is within 15% of primary>",
  "push_factors": [
    {
      "id": "<P1-P14>",
      "name": "<factor name>",
      "intensity": <0.0|0.33|0.67|1.0>,
      "quest": "<quest name>",
      "quote": "<direct quote from transcript>"
    }
  ],
  "pull_factors": [
    {
      "id": "<L1-L16>",
      "name": "<factor name>",
      "intensity": <0.0|0.33|0.67|1.0>,
      "quest": "<quest name>",
      "quote": "<direct quote from transcript>"
    }
  ],
  "differentiator_signals": {
    "tradeoff": "<quest name or null>",
    "risk_appetite": "<quest name or null>",
    "reflection": "<quest name or null>"
  },
  "narrative_summary": "<3-4 sentences in third person describing the person's situation>",
  "confidence": "<high|medium|low>",
  "confidence_notes": "<explanation if medium or low, else null>"
}

**Important rules for the output:**
- Only include push_factors and pull_factors that scored > 0 (were actually mentioned)
- Sort factors by intensity (highest first)
- Include the top 3-5 push factors and top 3-5 pull factors
- The quote field must be a DIRECT quote from the transcript, not a paraphrase
- If the person didn't answer a differentiator question, set that field to null
- Confidence is "high" if primary quest leads by >15%, "medium" if lead is 5-15%, "low" if <5%`;

/**
 * Analyze a conversation transcript and classify the caller's quest.
 *
 * @param {Array<{role: string, message: string}>} transcript - The call transcript
 * @param {Object|null} previousClassification - Previous cumulative classification, if any
 * @returns {Promise<Object>} Structured quest classification
 */
async function classifyQuest(transcript, previousClassification) {
  if (!process.env.OPENAI_API_KEY) {
    console.error('❌ OPENAI_API_KEY not set — skipping quest classification');
    return null;
  }

  const transcriptText = transcript
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.message}`)
    .join('\n');

  let userMessage = `Here is the conversation transcript to analyze:\n\n${transcriptText}`;

  if (previousClassification) {
    userMessage += `\n\n---\n\nPREVIOUS CLASSIFICATION (from earlier calls — use this as context to refine, not override):\n${JSON.stringify(previousClassification, null, 2)}\n\nThis is a follow-up call. Combine signals from this new transcript with the previous classification to produce an updated cumulative assessment. If the new conversation provides stronger signal on a dimension, update the score accordingly. If a dimension wasn't explored in this call, keep the previous score.`;
  }

  try {
    const response = await getOpenAI().chat.completions.create({
      model: 'gpt-4',
      temperature: 0.3,
      messages: [
        { role: 'system', content: ANALYSIS_PROMPT },
        { role: 'user', content: userMessage }
      ]
    });

    const content = response.choices[0].message.content.trim();

    // Strip markdown fences if present
    let jsonStr = content;
    if (jsonStr.startsWith('```')) {
      jsonStr = jsonStr.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
    }

    const classification = JSON.parse(jsonStr);
    console.log('✅ Quest classification complete:', classification.primary_quest,
      `(${classification.confidence} confidence)`);
    return classification;
  } catch (err) {
    console.error('❌ Quest classification failed:', err.message);
    return null;
  }
}

module.exports = { classifyQuest };
