// Writes a made-up employee sheet and a ZIP of dummy payslip PDFs to sample-data/, for a
// dry run (DRY_RUN=true npm start). Every name, address and NI number here is invented.
// Usage: npm run sample
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import XLSX from 'xlsx';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sample-data');

// Obviously fake NI numbers (the prefixes below are never issued).
const EMPLOYEES = [
  ['E001', 'Alice Smith', 'QQ123456C'],
  ['E002', 'Bob Jones', 'QQ234567D'],
  ['E003', 'Carla Ruiz', 'QQ345678A'],
  ['E004', 'Dev Patel', 'QQ456789B'],
  // No PDF for this one, so the review screen shows a skipped recipient.
  ['E005', 'Nico Rossi', 'QQ567890C']
];

function onePagePdf(title) {
  const text = `BT /F1 18 Tf 72 720 Td (${title}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

fs.mkdirSync(OUT, { recursive: true });

const rows = [['EENo', 'FullName', 'NI No', 'Email Address']];
for (const [no, name, ni] of EMPLOYEES) {
  rows.push([no, name, ni, `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`]);
}
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Employees');
fs.writeFileSync(path.join(OUT, 'sample-employees.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));

const zip = new AdmZip();
for (const [, name] of EMPLOYEES.slice(0, -1)) {
  zip.addFile(`Payslip_${name.replace(/ /g, '_')}_2026-08.pdf`, onePagePdf(`Sample payslip, ${name}`));
}
zip.addFile('Payslip_Contractor_Temp_2026-08.pdf', onePagePdf('Sample payslip, spare file'));
zip.writeZip(path.join(OUT, 'sample-payslips.zip'));

fs.copyFileSync(path.join(OUT, '..', 'config', 'sample-recipients.example.csv'), path.join(OUT, 'sample-recipients.csv'));
console.log(`Wrote sample-employees.xlsx, sample-payslips.zip and sample-recipients.csv to ${OUT}`);
