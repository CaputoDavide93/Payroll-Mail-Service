import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import * as XLSX from 'xlsx';
import { matchAttachments } from './match-attachments.js';
import { DATA_DIR } from './db.js';
import { getAnthropicApiKey } from './settings.js';

const execFileAsync = promisify(execFile);

// Limits to guard against ZIP bombs and oversized uploads
const MAX_UNZIPPED_BYTES = 200 * 1024 * 1024; // 200 MB across all files
const MAX_FILES = 500;
const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per PDF

export const PAYSLIPS_DIR = path.join(DATA_DIR, 'payslips');

// Retention for protected payslips (payroll PII). Both are env-configurable:
//   PAYSLIP_DELETE_AFTER_SEND=false  keep each protected PDF after it is sent (default: delete)
//   PAYSLIP_RETENTION_DAYS=N         delete whole runs N days after preparation (default 7, 0 = never)
export const DELETE_AFTER_SEND = process.env.PAYSLIP_DELETE_AFTER_SEND !== 'false';
export const RETENTION_DAYS = (() => {
  const n = Number(process.env.PAYSLIP_RETENTION_DAYS);
  return process.env.PAYSLIP_RETENTION_DAYS !== undefined && process.env.PAYSLIP_RETENTION_DAYS !== '' && Number.isFinite(n) && n >= 0 ? n : 7;
})();

// Verify qpdf is available before attempting any protection.
async function assertQpdf() {
  try {
    await execFileAsync('qpdf', ['--version']);
  } catch {
    throw new Error('qpdf is not installed or not in PATH. PDF protection is unavailable.');
  }
}

// Must start with a word char (prevents dot-leading filenames like .hidden.pdf).
const SAFE_FILENAME_RE = /^[\w][\w. -]*\.pdf$/i;

export function parseExcel(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });

  return rows.map((row) => {
    const norm = {};
    for (const [k, v] of Object.entries(row)) {
      norm[k.toLowerCase().replace(/\s+/g, '_')] = String(v).trim();
    }
    return {
      ee_no: norm['eeno'] || norm['ee_no'] || norm['employee_no'] || '',
      name: norm['fullname'] || norm['full_name'] || norm['name'] || '',
      ni_no: norm['ni_no'] || norm['nino'] || norm['ni_number'] || norm['national_insurance'] || '',
      email: norm['email_address'] || norm['email'] || ''
    };
  }).filter((r) => r.email && r.name);
}

// Two employees on one address would overwrite each other in the email-keyed lookup and one
// of them would get the other's NI number and inbox. Refuse the whole sheet instead.
export function assertUniqueEmails(recipients) {
  const seen = new Map();
  const dupes = new Set();
  for (const r of recipients) {
    const key = String(r.email).trim().toLowerCase();
    if (seen.has(key)) dupes.add(key);
    else seen.set(key, r);
  }
  if (dupes.size > 0) {
    throw new Error(`The spreadsheet lists the same email address for more than one employee: ${[...dupes].join(', ')}. Give each employee their own address and upload again.`);
  }
}

export function extractZip(buffer, destFolder) {
  fs.mkdirSync(destFolder, { recursive: true });
  const zip = new AdmZip(buffer);
  const extracted = [];
  const seen = new Set();
  let totalBytes = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    if (path.extname(entry.entryName).toLowerCase() !== '.pdf') continue;
    const safeName = path.basename(entry.entryName);
    if (!SAFE_FILENAME_RE.test(safeName)) continue;
    const key = safeName.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate PDF filename in ZIP: ${safeName}`);
    const declaredSize = entry.header?.size || 0; // uncompressed size
    if (declaredSize > MAX_FILE_BYTES) throw new Error(`File too large: ${safeName} (> ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB)`);
    const data = entry.getData();
    const realSize = data.length;
    if (realSize > MAX_FILE_BYTES) throw new Error(`File too large: ${safeName} (> ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB)`);
    if (totalBytes + realSize > MAX_UNZIPPED_BYTES) throw new Error('ZIP too large: total uncompressed size exceeds 200 MB.');
    seen.add(key);
    totalBytes += realSize;
    if (extracted.length + 1 > MAX_FILES) throw new Error(`ZIP has too many files (>${MAX_FILES}).`);
    const outPath = path.join(destFolder, safeName);
    fs.writeFileSync(outPath, data);
    extracted.push(safeName);
  }
  return extracted;
}

export async function protectPdf(inputPath, outputPath, password, jobDir = os.tmpdir()) {
  // Pass the passwords via a chmod-600 JSON job file so the NI-number password never appears
  // in process arguments (visible via ps / /proc/PID/cmdline). qpdf 12.3 on some platforms no
  // longer expands @argfiles, so the job file is the portable way to keep them out of argv.
  // jobDir is inside the run's folder when called from preparePayslips, so removing the run
  // (timeout, crash, startup recovery) removes the job file with it.
  const jobfile = path.join(jobDir, `qpdf-${randomBytes(12).toString('hex')}.json`);
  const job = {
    inputFile: inputPath,
    outputFile: outputPath,
    encrypt: { userPassword: password, ownerPassword: password, '256bit': {} }
  };
  fs.writeFileSync(jobfile, JSON.stringify(job), { mode: 0o600 });
  try {
    await execFileAsync('qpdf', [`--job-json-file=${jobfile}`], { timeout: QPDF_TIMEOUT_MS });
  } catch {
    // Don't propagate qpdf's raw error — it may echo the jobfile/inputs.
    // Remove any partial output file qpdf may have created before throwing.
    try { fs.unlinkSync(outputPath); } catch (e) { console.warn('[protectPdf] failed to remove partial output:', outputPath, e.message); }
    throw new Error('PDF protection failed (qpdf error).');
  } finally {
    try { fs.unlinkSync(jobfile); } catch { /* ignore */ }
  }
}

const QPDF_TIMEOUT_MS = 60_000;

const PREFLIGHT_BATCH_SIZE = 100;

/**
 * AI pre-flight check: review matches for suspicious pairings before sending.
 * Batches inputs so large payrolls don't exceed token limits.
 * Returns { issues, all_clear, summary, skipped? }
 */
export async function preflightCheck(results) {
  const apiKey = getAnthropicApiKey();
  if (!apiKey) return { issues: [], all_clear: true, skipped: true };

  const allIssues = [];
  let allClear = true;
  const summaries = [];

  for (let i = 0; i < results.length; i += PREFLIGHT_BATCH_SIZE) {
    const batch = results.slice(i, i + PREFLIGHT_BATCH_SIZE);
    const batchNum = Math.floor(i / PREFLIGHT_BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(results.length / PREFLIGHT_BATCH_SIZE);

    const prompt = `You are a payroll compliance reviewer doing a final pre-send check.${totalBatches > 1 ? ` (Batch ${batchNum} of ${totalBatches})` : ''}

Below are payslip file assignments — each employee is matched to a PDF file that will be password-protected with their NI number and emailed to them.

Assignments:
${JSON.stringify(batch.map((r) => ({ email: r.email, name: r.name, filename: r.filename, confidence: r.confidence })), null, 2)}

Review for potential errors:
- Does the filename plausibly correspond to the person's name?
- Are any matches flagged "low" confidence suspicious?
- Could any two assignments be swapped (i.e. wrong person gets wrong file)?
- Any duplicate filenames? Any obviously wrong pairings?

Be conservative: flag anything uncertain. A false alarm is cheaper than a wrong payslip.

Return ONLY a JSON object — no markdown, no explanation:
{"issues":[{"email":"...","name":"...","filename":"...","severity":"high|medium","message":"..."}],"all_clear":true|false,"summary":"one sentence"}

If no issues found: {"issues":[],"all_clear":true,"summary":"All assignments look correct."}`;

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }]
      })
    });

    if (!res.ok) throw new Error(`Claude API error ${res.status}`);

    const data = await res.json();
    const text = data.content?.[0]?.text || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Claude returned no JSON in pre-flight response.');
    let parsed;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      throw new Error('Claude returned malformed JSON in pre-flight response.');
    }

    if (parsed.issues?.length) allIssues.push(...parsed.issues);
    if (!parsed.all_clear) allClear = false;
    if (parsed.summary) summaries.push(parsed.summary);
  }

  return {
    issues: allIssues,
    all_clear: allClear,
    summary: summaries.join(' ')
  };
}

/**
 * Full pipeline: parse Excel + extract ZIP → AI-match → protect each PDF.
 * NI numbers are used internally for protection and NEVER returned in results.
 */
// Collision-resistant run ID: timestamp + 4 random bytes. The caller may mint it first so it
// can remove the run's folder itself if this pipeline is killed part-way (see run-payslip-job.js).
export function newRunId() {
  return Date.now().toString(36) + randomBytes(4).toString('hex');
}

export async function preparePayslips(xlsxBuffer, zipBuffer, apiKey, runId = newRunId()) {
  await assertQpdf();

  const rawDir = path.join(PAYSLIPS_DIR, runId, 'raw');
  const protectedDir = path.join(PAYSLIPS_DIR, runId, 'protected');
  const jobDir = path.join(PAYSLIPS_DIR, runId, 'jobs');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(protectedDir, { recursive: true });
  fs.mkdirSync(jobDir, { recursive: true, mode: 0o700 });

  let extractionDone = false;
  const results = [];
  try {
    // 1. Parse recipients from Excel
    const recipients = parseExcel(xlsxBuffer);
    if (recipients.length === 0) throw new Error('No valid recipients found in Excel file.');
    assertUniqueEmails(recipients);

    // 2. Extract PDFs from ZIP
    const extractedFiles = extractZip(zipBuffer, rawDir);
    if (extractedFiles.length === 0) throw new Error('No valid PDF files found in the uploaded ZIP.');
    extractionDone = true;

    // 3. Match filenames → recipients (AI + fuzzy)
    const { matched, unmatched, unmatched_files, ai_errors } = await matchAttachments(
      recipients.map((r) => ({ email: r.email, name: r.name })),
      rawDir,
      apiKey
    );

    const recipientMap = new Map(recipients.map((r) => [r.email.toLowerCase(), r]));

    // 4. Password-protect each matched PDF
    const protect_errors = [];

    for (const m of matched) {
      const rec = recipientMap.get(m.email.toLowerCase());
      if (!rec) continue;
      if (!rec.ni_no) {
        protect_errors.push({ email: m.email, error: 'Missing NI No — cannot set PDF password.' });
        continue;
      }
      const outName = path.basename(m.filename, '.pdf') + '_protected.pdf';
      const outPath = path.join(protectedDir, outName);
      try {
        await protectPdf(m.path, outPath, rec.ni_no, jobDir);
        // NI No is NOT included in results — it's only used for protection above
        results.push({
          email: m.email,
          name: m.name,
          filename: outName,
          protected_path: outPath,
          confidence: m.confidence
        });
      } catch (err) {
        protect_errors.push({ email: m.email, error: err.message });
      }
    }

    return { results, unmatched, unmatched_files, protect_errors, ai_errors, run_id: runId };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
    // Always delete raw (unprotected) PDFs once extraction is done — reduces PII on disk.
    // If extraction never started, clean up the empty run directory instead.
    if (extractionDone) {
      // If all protections failed, clean up empty protectedDir too
      if (results.length === 0) fs.rmSync(protectedDir, { recursive: true, force: true });
      fs.rmSync(rawDir, { recursive: true, force: true });
    } else {
      fs.rmSync(path.join(PAYSLIPS_DIR, runId), { recursive: true, force: true });
    }
  }
}

// ---- Run management ----

export function listRuns() {
  if (!fs.existsSync(PAYSLIPS_DIR)) return [];
  return fs.readdirSync(PAYSLIPS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const runPath = path.join(PAYSLIPS_DIR, d.name);
      const resultFile = path.join(runPath, 'results.json');
      let created = null;
      let recipient_count = 0;
      let name = null;
      try {
        const stat = fs.statSync(resultFile);
        created = stat.mtime.toISOString();
        const data = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
        recipient_count = data.results?.length || 0;
        name = data.name || null;
      } catch { /* ignore */ }
      return { run_id: d.name, created, recipient_count, name };
    })
    .sort((a, b) => (b.created || '').localeCompare(a.created || ''));
}

export function deleteRun(runId) {
  if (!/^[a-z0-9]+$/.test(runId)) throw new Error('Invalid run_id.');
  const runPath = path.join(PAYSLIPS_DIR, runId);
  const resolved = path.resolve(runPath);
  if (!resolved.startsWith(path.resolve(PAYSLIPS_DIR) + path.sep)) throw new Error('Invalid run_id.');
  // Use force:false so ENOENT bubbles up as "not found" rather than silently succeeding.
  try {
    fs.rmSync(runPath, { recursive: true, force: false });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('Run not found.');
    throw err;
  }
}

// Remove one run folder (raw PDFs, protected PDFs, job files). Safe to call for a run that
// never got created. Used by the parent when a preparation job times out or dies.
export function discardRun(runId) {
  if (!/^[a-z0-9]+$/.test(String(runId))) throw new Error('Invalid run_id.');
  fs.rmSync(path.join(PAYSLIPS_DIR, runId), { recursive: true, force: true });
}

// Startup recovery. Nothing can be mid-preparation when the process has just started, so any
// `raw` (unprotected PDFs) or `jobs` (qpdf job files holding NI numbers) folder left by a
// crash or a killed worker is garbage, and so is a run that never produced results.json.
// Also sweeps qpdf job files that older versions left in the OS temp folder.
// Returns the number of run folders touched.
export function purgeLeftovers() {
  let touched = 0;
  if (fs.existsSync(PAYSLIPS_DIR)) {
    for (const d of fs.readdirSync(PAYSLIPS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const runPath = path.join(PAYSLIPS_DIR, d.name);
      if (!fs.existsSync(path.join(runPath, 'results.json'))) {
        fs.rmSync(runPath, { recursive: true, force: true });
        touched++;
        continue;
      }
      for (const sub of ['raw', 'jobs']) {
        const p = path.join(runPath, sub);
        if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); touched++; }
      }
    }
  }
  try {
    for (const f of fs.readdirSync(os.tmpdir())) {
      if (/^qpdf-[0-9a-f]{24}\.json$/.test(f)) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
    }
  } catch { /* tmp folder unreadable: nothing to sweep */ }
  return touched;
}

export function deleteAllRuns() {
  if (!fs.existsSync(PAYSLIPS_DIR)) return 0;
  const runs = fs.readdirSync(PAYSLIPS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of runs) {
    fs.rmSync(path.join(PAYSLIPS_DIR, d.name), { recursive: true, force: true });
  }
  return runs.length;
}

// ---- Retention ----

// True when p resolves to a file inside PAYSLIPS_DIR (never touch shared campaign uploads).
export function isPayslipPath(p) {
  if (!p) return false;
  return path.resolve(p).startsWith(path.resolve(PAYSLIPS_DIR) + path.sep);
}

// Delete a protected payslip once it has been sent. Returns true if a file was removed.
export function deletePayslipFile(p) {
  if (!isPayslipPath(p)) return false;
  try { fs.unlinkSync(p); return true; } catch { return false; }
}

// Delete runs older than maxAgeDays. `isInUse(runDir)` lets the caller protect runs that
// still have unsent recipients so a long-paused campaign doesn't lose its attachments.
// Returns the number of runs deleted.
export function purgeExpiredRuns(maxAgeDays, isInUse = () => false, now = Date.now()) {
  if (!(maxAgeDays > 0) || !fs.existsSync(PAYSLIPS_DIR)) return 0;
  const cutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
  let deleted = 0;
  for (const d of fs.readdirSync(PAYSLIPS_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const runPath = path.join(PAYSLIPS_DIR, d.name);
    let mtime;
    try {
      mtime = fs.statSync(path.join(runPath, 'results.json')).mtimeMs;
    } catch {
      try { mtime = fs.statSync(runPath).mtimeMs; } catch { continue; }
    }
    if (mtime > cutoff) continue;
    if (isInUse(runPath)) continue;
    fs.rmSync(runPath, { recursive: true, force: true });
    deleted++;
  }
  return deleted;
}
