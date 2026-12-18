import fs from 'node:fs';
import path from 'node:path';

const SUPPORTED_EXTS = new Set(['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.png', '.jpg', '.jpeg']);

export function listAttachmentFiles(folderPath) {
  if (!fs.existsSync(folderPath)) throw new Error(`Folder not found: ${folderPath}`);
  const stat = fs.statSync(folderPath);
  if (!stat.isDirectory()) throw new Error(`Not a directory: ${folderPath}`);
  return fs.readdirSync(folderPath)
    .filter((f) => SUPPORTED_EXTS.has(path.extname(f).toLowerCase()))
    .sort();
}

function normStr(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ' ').trim();
}

// Strip control chars and newlines to prevent prompt injection via employee names or filenames.
function sanitize(s) {
  return String(s).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200);
}

// Whole-token set of a name or a file name (extension dropped). "Joanne_Smith.pdf" gives
// {joanne, smith}; it never contains "ann", so "Ann Smith" cannot match it.
function nameTokens(s) {
  return normStr(s).split(/\s+/).filter(Boolean);
}
function fileTokens(filename) {
  return nameTokens(path.basename(filename, path.extname(filename)));
}
const sameSet = (a, b) => a.length === b.length && a.every((t) => b.includes(t));

// Pair a name with a file by whole name tokens only. Returns the filename, or null when there
// is no match OR the match is not unique: a payslip must never go to a guessed person, so
// anything ambiguous is left unmatched for a human to resolve.
//  1. A file whose tokens are exactly the name's tokens wins, if it is the only one.
//  2. Otherwise a file that contains every name token plus extras (e.g. a month) counts,
//     but only if it is the only one and is not the exact file of another recipient.
export function fuzzyMatch(name, filenames, usedFiles = new Set(), allNames = []) {
  const parts = [...new Set(nameTokens(name))];
  if (parts.length === 0) return null;
  const free = filenames.filter((f) => !usedFiles.has(f)).map((f) => ({ f, tokens: fileTokens(f) }));
  const exact = free.filter(({ tokens }) => sameSet(parts, [...new Set(tokens)]));
  if (exact.length === 1) return exact[0].f;
  if (exact.length > 1) return null;

  const otherSets = allNames.map((n) => [...new Set(nameTokens(n))]).filter((t) => t.length > 0 && !sameSet(t, parts));
  const loose = free.filter(({ tokens }) => parts.every((p) => tokens.includes(p))
    && !otherSets.some((t) => sameSet(t, [...new Set(tokens)])));
  return loose.length === 1 ? loose[0].f : null;
}

const AI_TIMEOUT_MS = 30_000;

async function aiMatch(recipients, filenames, apiKey) {
  const prompt = `You are matching payroll attachment files to employee recipients.

Recipients (JSON):
${JSON.stringify(recipients.map((r) => ({ email: sanitize(r.email), name: sanitize(r.name) })), null, 2)}

Available files:
${filenames.map((f, i) => `${i + 1}. ${sanitize(f)}`).join('\n')}

Match each recipient to their file. Be flexible: handle different separators (space, underscore, hyphen, dot), case differences, reversed name order (last first vs first last), accents, initials, and abbreviations.

Return ONLY a JSON array — no explanation, no markdown. Format:
[{"email":"...","filename":"...","confidence":"high|medium|low"}]

Only include recipients you matched. Skip unmatched ones.`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('AI matching timed out')), AI_TIMEOUT_MS);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }]
    }),
    signal: controller.signal
  });
  clearTimeout(timer);

  if (!res.ok) {
    throw new Error(`Claude API error ${res.status}`);  // don't surface raw API response
  }

  const data = await res.json();
  const text = data.content?.[0]?.text || '';

  // Extract JSON array — handle fences, leading text, trailing text
  const jsonMatch = text.match(/\[[\s\S]*\]/);
  if (!jsonMatch) throw new Error('Claude returned no JSON array in matching response.');
  try {
    return JSON.parse(jsonMatch[0]);
  } catch {
    throw new Error('Claude returned malformed JSON in matching response.');
  }
}

export async function matchAttachments(recipients, folderPath, apiKey) {
  if (!recipients || recipients.length === 0) throw new Error('Recipients list is empty.');
  const files = listAttachmentFiles(folderPath);
  if (files.length === 0) throw new Error(`No supported files found in ${folderPath}`);

  let aiResults = [];
  const aiErrors = [];

  if (apiKey) {
    try {
      aiResults = await aiMatch(recipients, files, apiKey);
    } catch (err) {
      aiErrors.push(err.message);
    }
  }

  // Keyed by email; also validate that filenames returned by AI actually exist
  const aiMap = new Map(
    aiResults
      .filter((r) => r.email && r.filename && files.includes(r.filename))
      .map((r) => [r.email.toLowerCase(), r])
  );

  const matched = [];
  const unmatched = [];
  const usedFiles = new Set();
  const allNames = recipients.map((r) => r.name);

  for (const recipient of recipients) {
    const emailKey = recipient.email.toLowerCase();
    let filename = null;
    let confidence = 'low';

    // 1. AI result — only use if file not already taken by an earlier recipient
    const aiHit = aiMap.get(emailKey);
    if (aiHit && !usedFiles.has(aiHit.filename)) {
      filename = aiHit.filename;
      confidence = aiHit.confidence || 'high';
    }

    // 2. Fuzzy fallback — skips already-used files internally
    if (!filename) {
      filename = fuzzyMatch(recipient.name, files, usedFiles, allNames);
      if (filename) confidence = 'medium';
    }

    if (filename) {
      matched.push({
        email: recipient.email,
        name: recipient.name,
        filename,
        path: path.join(folderPath, filename),
        confidence
      });
      usedFiles.add(filename);
    } else {
      unmatched.push(recipient);
    }
  }

  const unmatched_files = files.filter((f) => !usedFiles.has(f));
  return { matched, unmatched, unmatched_files, ai_errors: aiErrors };
}
