import JSZip from 'jszip';

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function colRef(colIndexZeroBased: number): string {
    let n = colIndexZeroBased + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

function xlsxLineDisplayWidth(line: string): number {
    let w = 0;
    for (const ch of line) {
        const cp = ch.codePointAt(0) ?? 0;
        w += cp > 127 ? 2.1 : 1.05;
    }
    return w;
}

function xlsxCellMaxLineWidth(value: string): number {
    let best = 0;
    for (const line of String(value ?? '').split(/\r?\n/)) {
        const w = xlsxLineDisplayWidth(line);
        if (w > best) best = w;
    }
    return best;
}

function sanitizeSheetName(raw: string, fallbackIndex: number): string {
    const cleaned = String(raw || '')
        .replace(/[:\\/?*[\]]+/g, '_')
        .trim()
        .slice(0, 31);
    return cleaned || `Sheet${fallbackIndex}`;
}

const XLSX_STYLES_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Microsoft YaHei"/></font>' +
    '<font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor indexed="22"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="4">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '</cellXfs>' +
    '</styleSheet>';

function buildSheetXml(rows: readonly (readonly string[])[]): string {
    const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const headerRow = rows[0] ?? [];
    const centeredCols = Array.from({ length: colCount }, (_, cIdx) =>
        /^(序号|编号|事项编号|事项序号|批复文号|核查结论|问题性质|当前状态|核查点通过\/总数)$/.test(String(headerRow[cIdx] ?? '').trim()),
    );
    const colWidths = Array.from({ length: colCount }, (_, cIdx) => {
        const hdr = String(headerRow[cIdx] ?? '');
        const isShortSeq = /^(序号|编号|事项编号|事项序号)$/.test(hdr.trim());
        const minW = isShortSeq ? 10 : Math.max(14, xlsxCellMaxLineWidth(hdr) + 5);
        const maxCap = isShortSeq ? 16 : 48;
        let width = minW;
        for (let rIdx = 1; rIdx < rows.length; rIdx++) {
            const cellVal = String(rows[rIdx]?.[cIdx] ?? '');
            width = Math.max(width, Math.min(maxCap, xlsxCellMaxLineWidth(cellVal) + 4));
        }
        return Number(width.toFixed(1));
    });

    const colsXml =
        colCount > 0
            ? `<cols>${colWidths
                  .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
                  .join('')}</cols>`
            : '';

    const sheetRows = rows
        .map((cells, rIdx) => {
            const rowNum = rIdx + 1;
            let maxWrappedLines = 1;
            const cellXml = cells
                .map((rawVal, cIdx) => {
                    const val = String(rawVal ?? '');
                    const ref = `${colRef(cIdx)}${rowNum}`;
                    const styleIdx = rIdx === 0 ? 1 : centeredCols[cIdx] ? 3 : 2;
                    if (rIdx > 0) {
                        const effColW = Math.max(8, (colWidths[cIdx] ?? 18) - 2);
                        const lines = val
                            .split(/\r?\n/)
                            .reduce((sum, ln) => sum + Math.max(1, Math.ceil(xlsxLineDisplayWidth(ln) / effColW)), 0);
                        if (lines > maxWrappedLines) maxWrappedLines = lines;
                    }
                    return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`;
                })
                .join('');
            const rowHeight = rIdx === 0 ? 28 : Math.min(140, Math.max(24, maxWrappedLines * 17 + 8));
            return `<row r="${rowNum}" ht="${rowHeight}" customHeight="1">${cellXml}</row>`;
        })
        .join('');

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${colsXml}<sheetData>${sheetRows}</sheetData></worksheet>`
    );
}

export async function buildMultiSheetXlsx(
    sheets: readonly { name: string; rows: readonly (readonly string[])[] }[],
): Promise<Buffer> {
    const normalizedSheets = (sheets.length ? sheets : [{ name: 'Sheet1', rows: [['']] }]).map((s, idx) => ({
        name: sanitizeSheetName(s.name, idx + 1),
        rows: s.rows,
    }));

    const zip = new JSZip();
    const overrides = normalizedSheets
        .map(
            (_, idx) =>
                `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join('');

    zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            overrides +
            '</Types>',
    );
    zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
            '</Relationships>',
    );
    const workbookSheetsXml = normalizedSheets
        .map((s, idx) => `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
        .join('');
    zip.file(
        'xl/workbook.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            `<sheets>${workbookSheetsXml}</sheets>` +
            '</workbook>',
    );
    const sheetRelsXml = normalizedSheets
        .map(
            (_, idx) =>
                `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
        )
        .join('');
    const stylesRelId = `rId${normalizedSheets.length + 1}`;
    zip.file(
        'xl/_rels/workbook.xml.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            sheetRelsXml +
            `<Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
            '</Relationships>',
    );
    zip.file('xl/styles.xml', XLSX_STYLES_XML);

    for (let idx = 0; idx < normalizedSheets.length; idx++) {
        zip.file(`xl/worksheets/sheet${idx + 1}.xml`, buildSheetXml(normalizedSheets[idx]!.rows));
    }
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function buildMinimalXlsx(sheetName: string, rows: string[][]): Promise<Buffer> {
    return buildMultiSheetXlsx([{ name: sheetName, rows }]);
}
