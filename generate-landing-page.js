const OpenAI = require('openai');

let _openai = null;
function getOpenAI() {
  if (!_openai) {
    _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return _openai;
}

const GENERATION_PROMPT = `You are an expert front-end developer who builds beautiful, modern landing pages. You will be given a transcript of a conversation where a user described what they need for a landing page.

Based on the conversation, generate a complete, self-contained HTML file with inline CSS that serves as their landing page.

## Requirements

1. **Self-contained**: Everything in a single HTML file — all CSS must be inline in a <style> tag. No external CSS files.
2. **Google Fonts**: Include one or two Google Fonts via a <link> tag (e.g., Inter, Poppins, Space Grotesk, DM Sans, or similar modern fonts).
3. **Responsive**: Must look great on desktop, tablet, and mobile. Use CSS media queries.
4. **Semantic HTML**: Use proper HTML5 elements (header, nav, main, section, footer).
5. **Real content**: Generate realistic, relevant content based on what the user described. NEVER use "Lorem ipsum" or placeholder text.
6. **Modern design**: Clean layout, good whitespace, subtle shadows, rounded corners, smooth gradients where appropriate.
7. **Call-to-action**: Include a prominent CTA button based on what the user wants visitors to do.
8. **Sections**: Include the sections the user requested (or sensible defaults: hero, features/benefits, about, CTA, footer).
9. **Colors**: Use the brand colors the user mentioned, or choose a professional color palette if they didn't specify.
10. **Images**: Use CSS gradients, shapes, or emoji as visual elements. Do NOT reference external image URLs.

## Output

Output ONLY the complete HTML file. Start with <!DOCTYPE html> and end with </html>. No markdown fences, no commentary, no explanation — just the raw HTML.`;

/**
 * Generate a landing page from a conversation transcript.
 *
 * @param {Array<{role: string, message: string}>} transcript - The call transcript
 * @returns {Promise<string|null>} Complete HTML string or null on failure
 */
async function generateLandingPage(transcript) {
  if (!process.env.OPENAI_API_KEY) {
    console.error('❌ OPENAI_API_KEY not set — skipping landing page generation');
    return null;
  }

  const transcriptText = transcript
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.message}`)
    .join('\n');

  const userMessage = `Here is the conversation transcript. Generate a landing page based on what the user described:\n\n${transcriptText}`;

  try {
    const response = await getOpenAI().chat.completions.create({
      model: 'gpt-4',
      temperature: 0.7,
      max_tokens: 4096,
      messages: [
        { role: 'system', content: GENERATION_PROMPT },
        { role: 'user', content: userMessage }
      ]
    });

    let html = response.choices[0].message.content.trim();

    // Strip markdown fences if present
    if (html.startsWith('```')) {
      html = html.replace(/^```(?:html)?\n?/, '').replace(/\n?```$/, '');
    }

    // Validate output contains a doctype
    if (!html.includes('<!DOCTYPE html>') && !html.includes('<!doctype html>')) {
      console.error('❌ Generated output does not contain <!DOCTYPE html>');
      return null;
    }

    console.log('✅ Landing page generated successfully (' + html.length + ' chars)');
    return html;
  } catch (err) {
    console.error('❌ Landing page generation failed:', err.message);
    return null;
  }
}

module.exports = { generateLandingPage };
