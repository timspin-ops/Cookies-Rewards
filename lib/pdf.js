function toWinAnsiLiteral(str) {
  const input = String(str ?? '');
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const code = ch.charCodeAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '(') out += '\\(';
    else if (ch === ')') out += '\\)';
    else if (code === 0x00a3) out += '\\243'; // £ in WinAnsiEncoding
    else if (code === 0x20ac) out += 'EUR '; // € fallback
    else if (code >= 32 && code <= 126) out += ch;
    else if (code >= 160 && code <= 255) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += ' ';
  }
  return `(${out})`;
}

function truncateText(str, maxLen) {
  const s = String(str ?? '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(0, maxLen - 3))}...`;
}

function formatMoney(pence, currency) {
  const neg = pence < 0;
  const abs = Math.abs(Number(pence || 0)) / 100;
  return `${neg ? '-' : ''}${currency}${abs.toFixed(2)}`;
}

function generateCustomersPdf({ customers, settings, periodLabel = 'All Time' }) {
  const currency = settings.currency_symbol || '£';
  const shopName = settings.shop_name || 'Cookies Pet Shop';
  const generatedStr = new Date().toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const totalBalancePence = customers.reduce(
    (acc, c) => acc + Number(c.rewards_balance_pence || 0),
    0
  );
  const totalSpentPence = customers.reduce(
    (acc, c) => acc + Number(c.total_spent_pence || 0),
    0
  );

  // A4 portrait: 595 x 842 pt
  const pageWidth = 595;
  const pageHeight = 842;
  const rowsPerPage = 34;

  const pages = [];
  const totalPages = Math.max(1, Math.ceil(customers.length / rowsPerPage));

  for (let p = 0; p < totalPages; p++) {
    const slice = customers.slice(p * rowsPerPage, (p + 1) * rowsPerPage);
    const ops = [];

    // Header band
    ops.push('0.573 0.251 0.055 rg'); // #92400E warm amber brown
    ops.push(`36 ${pageHeight - 78} ${pageWidth - 72} 46 re f`);

    ops.push('1 1 1 rg');
    ops.push(`BT /F2 16 Tf 48 ${pageHeight - 52} Td ${toWinAnsiLiteral(`${shopName} - Customer Rewards Balances`)} Tj ET`);
    ops.push(`BT /F1 9 Tf 48 ${pageHeight - 68} Td ${toWinAnsiLiteral(`Period: ${periodLabel}   |   Generated: ${generatedStr}   |   Page ${p + 1} of ${totalPages}`)} Tj ET`);

    // Summary box on page 1
    let tableTopY = pageHeight - 102;
    if (p === 0) {
      ops.push('0.996 0.953 0.780 rg');
      ops.push(`36 ${pageHeight - 122} ${pageWidth - 72} 34 re f`);
      ops.push('0.169 0.129 0.094 rg');
      ops.push(
        `BT /F2 10 Tf 48 ${pageHeight - 109} Td ${toWinAnsiLiteral(
          `Total Customers: ${customers.length}     Total Rewards Owed: ${formatMoney(
            totalBalancePence,
            currency
          )}     Total Recorded Spend: ${formatMoney(totalSpentPence, currency)}`
        )} Tj ET`
      );
      tableTopY = pageHeight - 144;
    }

    // Table header
    ops.push('0.945 0.918 0.875 rg');
    ops.push(`36 ${tableTopY - 14} ${pageWidth - 72} 18 re f`);
    ops.push('0.169 0.129 0.094 rg');

    const headerY = tableTopY - 8;
    ops.push(`BT /F2 9 Tf 42 ${headerY} Td ${toWinAnsiLiteral('Customer Name')} Tj ET`);
    ops.push(`BT /F2 9 Tf 156 ${headerY} Td ${toWinAnsiLiteral('Phone')} Tj ET`);
    ops.push(`BT /F2 9 Tf 236 ${headerY} Td ${toWinAnsiLiteral('Address')} Tj ET`);
    ops.push(`BT /F2 9 Tf 384 ${headerY} Td ${toWinAnsiLiteral('Since')} Tj ET`);
    ops.push(`BT /F2 9 Tf 436 ${headerY} Td ${toWinAnsiLiteral('Card')} Tj ET`);
    ops.push(`BT /F2 9 Tf 486 ${headerY} Td ${toWinAnsiLiteral('Rate')} Tj ET`);
    ops.push(`BT /F2 9 Tf 522 ${headerY} Td ${toWinAnsiLiteral('Balance')} Tj ET`);

    let rowY = tableTopY - 30;
    for (let i = 0; i < slice.length; i++) {
      const c = slice[i];
      if (i % 2 === 1) {
        ops.push('0.980 0.969 0.949 rg');
        ops.push(`36 ${rowY - 5} ${pageWidth - 72} 17 re f`);
      }
      ops.push('0.169 0.129 0.094 rg');

      const nameTxt = truncateText(c.name || '(No Name)', 20) + (c.is_test ? ' *' : '');
      const phoneTxt = truncateText(c.phone || '-', 14);
      const addrTxt = truncateText(c.address || '-', 26);
      const sinceDt = c.created_at ? new Date(c.created_at) : null;
      const sinceTxt =
        sinceDt && !Number.isNaN(sinceDt.getTime())
          ? sinceDt.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
          : '-';
      const cardTxt = truncateText(c.card_number || '-', 9);
      const rateTxt = `${Number(c.effective_reward_percent || 0)}%`;
      const balTxt = formatMoney(c.rewards_balance_pence, currency);

      ops.push(`BT /F1 8.5 Tf 42 ${rowY} Td ${toWinAnsiLiteral(nameTxt)} Tj ET`);
      ops.push(`BT /F1 8.5 Tf 156 ${rowY} Td ${toWinAnsiLiteral(phoneTxt)} Tj ET`);
      ops.push(`BT /F1 8.5 Tf 236 ${rowY} Td ${toWinAnsiLiteral(addrTxt)} Tj ET`);
      ops.push(`BT /F1 8.5 Tf 384 ${rowY} Td ${toWinAnsiLiteral(sinceTxt)} Tj ET`);
      ops.push(`BT /F1 8.5 Tf 436 ${rowY} Td ${toWinAnsiLiteral(cardTxt)} Tj ET`);
      ops.push(`BT /F1 8.5 Tf 486 ${rowY} Td ${toWinAnsiLiteral(rateTxt)} Tj ET`);
      ops.push(`BT /F2 8.5 Tf 522 ${rowY} Td ${toWinAnsiLiteral(balTxt)} Tj ET`);

      rowY -= 18;
    }

    // Footer
    ops.push('0.45 0.40 0.36 rg');
    ops.push(
      `BT /F1 8 Tf 36 28 Td ${toWinAnsiLiteral(
        'Cookies Reward Center (Local Report)   * = Test/Demo Customer'
      )} Tj ET`
    );

    pages.push(ops.join('\n'));
  }

  // Assemble PDF objects with exact byte offsets
  const objects = [];
  // 1: Catalog, 2: Pages, 3: Font Helvetica, 4: Font Helvetica-Bold, 5..: Page + Content pairs
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

  const pageRefs = [];
  let nextObjNum = 5;
  for (const contentStream of pages) {
    const pageObjNum = nextObjNum++;
    const contentObjNum = nextObjNum++;
    pageRefs.push(`${pageObjNum} 0 R`);

    const streamBytes = Buffer.byteLength(contentStream, 'latin1');
    objects[pageObjNum] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >>`;
    objects[contentObjNum] = `<< /Length ${streamBytes} >>\nstream\n${contentStream}\nendstream`;
  }

  objects[2] = `<< /Type /Pages /Count ${pageRefs.length} /Kids [${pageRefs.join(' ')}] >>`;

  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let byteOffset = chunks[0].length;
  const offsets = [0];

  for (let id = 1; id < objects.length; id++) {
    offsets[id] = byteOffset;
    const objStr = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    const buf = Buffer.from(objStr, 'latin1');
    chunks.push(buf);
    byteOffset += buf.length;
  }

  const xrefOffset = byteOffset;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer =
    `${xref}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  chunks.push(Buffer.from(trailer, 'latin1'));
  return Buffer.concat(chunks);
}

module.exports = {
  generateCustomersPdf,
};
