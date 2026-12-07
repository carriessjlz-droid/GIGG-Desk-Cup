/* ============================================================
 * xlsx.js — 极简 .xlsx 读写（不依赖任何第三方库）
 *   读：解析 ZIP 中央目录 → 用浏览器内置 DecompressionStream 解压
 *       → 解析 sheet XML / sharedStrings
 *   写：以 store（不压缩）方式打包 ZIP，生成合规的 .xlsx
 * 说明：只处理首个工作表、纯文本单元格，足够对阵表这类简单表格
 * ============================================================ */
const XLSX = (function () {

  /* ---------------- CRC32（打包 ZIP 必需） ---------------- */
  let CRC_TABLE = null;
  function crc32(u8) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) crc = CRC_TABLE[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------------- 解压单个条目 ---------------- */
  async function inflateRaw(u8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前浏览器不支持解压 .xlsx，请在 Excel 里另存为 CSV 后导入');
    }
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /* ---------------- 打开 ZIP ---------------- */
  async function unzip(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    const dec = new TextDecoder();

    let eocd = -1;
    const floor = Math.max(0, u8.length - 66000);
    for (let i = u8.length - 22; i >= floor; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 .xlsx 文件（可能被加密或已损坏）');

    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const entries = {};
    for (let i = 0; i < count; i++) {
      if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const csize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const cmtLen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
      entries[name] = { method, csize, lho };
      off += 46 + nameLen + extraLen + cmtLen;
    }
    return { u8, dv, dec, entries };
  }

  async function readEntry(zip, name) {
    const e = zip.entries[name];
    if (!e) return null;
    const { u8, dv } = zip;
    if (dv.getUint32(e.lho, true) !== 0x04034b50) throw new Error('压缩包结构损坏');
    const nameLen = dv.getUint16(e.lho + 26, true);
    const extraLen = dv.getUint16(e.lho + 28, true);
    const start = e.lho + 30 + nameLen + extraLen;
    const raw = u8.subarray(start, start + e.csize);
    const data = e.method === 0 ? raw : await inflateRaw(raw);
    return zip.dec.decode(data);
  }

  function pickSheet(zip) {
    const names = Object.keys(zip.entries);
    if (names.includes('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
    return names
      .filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0] || null;
  }

  /* ---------------- XML → 表格 ---------------- */
  function unescapeXml(s) {
    return String(s)
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  function parseShared(xml) {
    const out = [];
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(xml))) {
      const inner = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
      let s = '';
      const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let t;
      while ((t = tre.exec(inner))) s += t[1];
      out.push(unescapeXml(s));
    }
    return out;
  }

  function colIndex(ref) {
    const letters = (String(ref).match(/^[A-Z]+/) || [''])[0];
    let n = 0;
    for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }

  function parseSheet(xml, shared) {
    const rows = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const cells = [];
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
      let cm;
      while ((cm = cellRe.exec(rm[1]))) {
        const attrs = cm[1] || cm[3] || '';
        const inner = cm[2] || '';
        const ref = (attrs.match(/r="([A-Z]+\d+)"/) || [])[1];
        if (!ref) continue;
        const type = (attrs.match(/t="([^"]+)"/) || [])[1] || 'n';
        const v = inner.match(/<v>([\s\S]*?)<\/v>/);
        let val = '';
        if (type === 's') val = v ? (shared[+v[1]] || '') : '';
        else if (type === 'inlineStr') {
          const t = inner.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
          val = t ? unescapeXml(t[1]) : '';
        } else if (type === 'str') val = v ? unescapeXml(v[1]) : '';
        else val = v ? v[1] : '';
        cells[colIndex(ref)] = String(val).trim();
      }
      if (cells.length) rows.push(cells);
    }
    return rows;
  }

  /* ---------------- 对外：读取 ---------------- */
  async function rows(buf) {
    const zip = await unzip(buf);
    const sheet = pickSheet(zip);
    if (!sheet) throw new Error('这个 .xlsx 里找不到工作表');
    const sheetXml = await readEntry(zip, sheet);
    const sharedXml = (await readEntry(zip, 'xl/sharedStrings.xml')) || '';
    return parseSheet(sheetXml || '', parseShared(sharedXml));
  }

  /* ---------------- 对外：CSV / 粘贴文本 ---------------- */
  function rowsFromCsv(text) {
    const s = String(text || '').replace(/^\ufeff/, '');
    const out = [];
    s.split(/\r?\n/).forEach(line => {
      if (!line.trim()) return;
      const cells = [];
      let cur = '', quoted = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') quoted = false;
          else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',' || ch === '\t' || ch === ';') { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      out.push(cells.map(c => c.trim()));
    });
    return out;
  }

  /* ---------------- 对外：生成 .xlsx ---------------- */
  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  function escXml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function colName(i) {
    let s = '';
    let n = i + 1;
    while (n > 0) {
      const r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function sheetXml(rows) {
    const body = rows.map((row, ri) => {
      const cells = row.map((v, ci) => (v === '' || v == null)
        ? ''
        : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"><is><t>${escXml(v)}</t></is></c>`).join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    }).join('');
    return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + '<cols><col min="1" max="1" width="10" customWidth="1"/><col min="2" max="3" width="20" customWidth="1"/></cols>'
      + `<sheetData>${body}</sheetData></worksheet>`;
  }

  function writeZip(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;

    files.forEach(f => {
      const name = enc.encode(f.name);
      const data = enc.encode(f.text);
      const crc = crc32(data);

      const lh = new Uint8Array(30 + name.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);      // 文件名 UTF-8
      lv.setUint16(8, 0, true);           // store，不压缩
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0x0021, true);     // 1980-01-01
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      lh.set(name, 30);

      const ch = new Uint8Array(46 + name.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x0021, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(name, 46);

      chunks.push(lh, data);
      central.push(ch);
      offset += lh.length + data.length;
    });

    const cdSize = central.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...chunks, ...central, eocd], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function build(rows) {
    const files = [
      {
        name: '[Content_Types].xml',
        text: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
          + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          + '<Default Extension="xml" ContentType="application/xml"/>'
          + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
          + '</Types>'
      },
      {
        name: '_rels/.rels',
        text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
          + '</Relationships>'
      },
      {
        name: 'xl/workbook.xml',
        text: `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" `
          + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          + '<sheets><sheet name="对阵" sheetId="1" r:id="rId1"/></sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
          + '</Relationships>'
      },
      { name: 'xl/worksheets/sheet1.xml', text: sheetXml(rows) }
    ];
    return writeZip(files);
  }

  function download(rows, filename) {
    const url = URL.createObjectURL(build(rows));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || '对阵模板.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return { rows, rowsFromCsv, build, download };
})();
