const zlib = require('node:zlib');

// Precompute CRC32 table for standard ZIP archive creation
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // Deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, endRecord]);
}

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetters(colIndexZeroBased) {
  let n = colIndexZeroBased + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function renderCell(rowIdx1, colIdx0, cell) {
  const ref = `${colLetters(colIdx0)}${rowIdx1}`;
  const styleAttr = cell.style ? ` s="${cell.style}"` : '';
  if (cell.type === 'number') {
    const num = Number.isFinite(Number(cell.value)) ? Number(cell.value) : 0;
    return `<c r="${ref}"${styleAttr}><v>${num}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${xmlEscape(cell.value)}</t></is></c>`;
}

function buildWorksheetXml(rows, colWidths) {
  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const rowsXml = rows
    .map((rowCells, rIdx) => {
      const rNum = rIdx + 1;
      const cellsXml = rowCells.map((cell, cIdx) => renderCell(rNum, cIdx, cell)).join('');
      return `<row r="${rNum}">${cellsXml}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function formatLocalDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function formatLocalTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function generateCustomersWorkbook({ customers, transactions, settings }) {
  const currency = settings.currency_symbol || '£';
  const currencyFmt = `"${xmlEscape(currency)}"#,##0.00;-"${xmlEscape(currency)}"#,##0.00;"${xmlEscape(currency)}"0.00`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="${currencyFmt}"/>
    <numFmt numFmtId="165" formatCode="0.00&quot;%&quot;"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF92400E"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><top style="thin"><color rgb="FF92400E"/></top><bottom style="double"><color rgb="FF92400E"/></bottom></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

  // Sheet 1: Customer Balances
  const sheet1Rows = [
    [
      { value: 'Customer ID', style: 1 },
      { value: 'Name', style: 1 },
      { value: 'Phone', style: 1 },
      { value: 'Address', style: 1 },
      { value: 'Card ID', style: 1 },
      { value: 'Customer Since', style: 1 },
      { value: 'Reward %', style: 1 },
      { value: `Current Balance (${currency})`, style: 1 },
      { value: `Total Spent (${currency})`, style: 1 },
      { value: `Total Earned (${currency})`, style: 1 },
      { value: `Total Redeemed (${currency})`, style: 1 },
      { value: 'Last Activity', style: 1 },
      { value: 'Account Type', style: 1 },
    ],
  ];

  let sumBalance = 0;
  let sumSpent = 0;
  let sumEarned = 0;
  let sumRedeemed = 0;

  for (const c of customers) {
    const bal = Number(c.rewards_balance_pence || 0) / 100;
    const spent = Number(c.total_spent_pence || 0) / 100;
    const earned = Number(c.total_earned_pence || 0) / 100;
    const redeemed = Number(c.total_redeemed_pence || 0) / 100;

    sumBalance += bal;
    sumSpent += spent;
    sumEarned += earned;
    sumRedeemed += redeemed;

    sheet1Rows.push([
      { type: 'number', value: Number(c.id), style: 0 },
      { value: c.name || '(No Name)', style: 0 },
      { value: c.phone || '', style: 0 },
      { value: c.address || '', style: 0 },
      { value: c.card_number || '', style: 0 },
      { value: formatLocalDate(c.created_at), style: 0 },
      { type: 'number', value: Number(c.effective_reward_percent || 0), style: 5 },
      { type: 'number', value: bal, style: 2 },
      { type: 'number', value: spent, style: 2 },
      { type: 'number', value: earned, style: 2 },
      { type: 'number', value: redeemed, style: 2 },
      { value: formatLocalTimestamp(c.last_activity_at || c.updated_at), style: 0 },
      { value: c.is_test ? 'Demo / Test' : 'Customer', style: 0 },
    ]);
  }

  sheet1Rows.push([
    { value: '', style: 3 },
    { value: `TOTAL (${customers.length} customers)`, style: 3 },
    { value: '', style: 3 },
    { value: '', style: 3 },
    { value: '', style: 3 },
    { value: '', style: 3 },
    { value: '', style: 3 },
    { type: 'number', value: Math.round(sumBalance * 100) / 100, style: 4 },
    { type: 'number', value: Math.round(sumSpent * 100) / 100, style: 4 },
    { type: 'number', value: Math.round(sumEarned * 100) / 100, style: 4 },
    { type: 'number', value: Math.round(sumRedeemed * 100) / 100, style: 4 },
    { value: formatLocalTimestamp(new Date().toISOString()), style: 3 },
    { value: '', style: 3 },
  ]);

  const sheet1Xml = buildWorksheetXml(sheet1Rows, [12, 24, 18, 36, 14, 15, 12, 18, 18, 18, 18, 22, 14]);

  // Sheet 2: All Transactions
  const sheet2Rows = [
    [
      { value: 'Transaction ID', style: 1 },
      { value: 'Date & Time', style: 1 },
      { value: 'Customer Name', style: 1 },
      { value: 'Phone', style: 1 },
      { value: 'Type', style: 1 },
      { value: `Purchase Amount (${currency})`, style: 1 },
      { value: 'Rate %', style: 1 },
      { value: `Reward Change (${currency})`, style: 1 },
      { value: `Previous Balance (${currency})`, style: 1 },
      { value: `New Balance (${currency})`, style: 1 },
      { value: 'Note', style: 1 },
    ],
  ];

  for (const t of transactions) {
    sheet2Rows.push([
      { type: 'number', value: Number(t.id), style: 0 },
      { value: formatLocalTimestamp(t.created_at), style: 0 },
      { value: t.customer_name || '(No Name)', style: 0 },
      { value: t.customer_phone || '', style: 0 },
      { value: t.type, style: 0 },
      { type: 'number', value: Number(t.purchase_amount_pence || 0) / 100, style: 2 },
      t.reward_percent_applied !== null && t.reward_percent_applied !== undefined
        ? { type: 'number', value: Number(t.reward_percent_applied), style: 5 }
        : { value: '', style: 0 },
      { type: 'number', value: Number(t.reward_delta_pence || 0) / 100, style: 2 },
      { type: 'number', value: Number(t.previous_balance_pence || 0) / 100, style: 2 },
      { type: 'number', value: Number(t.new_balance_pence || 0) / 100, style: 2 },
      { value: t.note || '', style: 0 },
    ]);
  }

  const sheet2Xml = buildWorksheetXml(sheet2Rows, [14, 22, 24, 18, 18, 18, 10, 18, 18, 18, 32]);

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Customer Balances" sheetId="1" r:id="rId1"/>
    <sheet name="All Transactions" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2Xml },
  ]);
}

module.exports = {
  generateCustomersWorkbook,
};
