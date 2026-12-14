/**
 * Component test for the whole file matrix (T005/T006/T007), run against the private
 * runtime components. Builds real fixtures in a disposable workspace, then exercises the
 * same reader/unpacker the audit tools use:
 *   ZIP (Chinese names) + nested ZIP (including ZIP bytes named .rar), no overwrite
 *   Real DOC/DOCX, XLS/XLSX, PPT/PPTX and PDF from private LibreOffice,
 *   OFD from OFDRW, TXT/MD/MARKDOWN/CSV, PNG/JPG/JPEG/WEBP/TIF/TIFF/GIF/BMP,
 *   official libarchive real RAR fixture (no claim of Chinese RAR names).
 * Fixtures are disposable. DSH_AUDIT_FORMAT_EVIDENCE optionally retains the targeted
 * two-page Office PDF and real page PNGs in a new external directory for visual review.
 */
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { mkdtemp, mkdir, writeFile, readFile, rm, copyFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, relative, isAbsolute, sep } from 'node:path'
import JSZip from 'jszip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'

import { DocumentReader } from '../lib/io/reader.js'
import { extractArchive } from '../lib/io/archives.js'
import { runtimePaths } from '../lib/io/process.js'
import { officeConvert } from '../lib/io/process.js'

const RUNTIME = (process.env.DSH_AUDIT_RUNTIME || '').trim()
if (!RUNTIME) {
  throw new Error('format-matrix-check requires DSH_AUDIT_RUNTIME pointing to a local headless Office/Java/7zip runtime directory')
}
const root = await mkdtemp(join(tmpdir(), 'audit-matrix-'))
const workspace = join(root, 'workspace')
await mkdir(join(workspace, '原始资料'), { recursive: true })
const reader = new DocumentReader(runtimePaths(RUNTIME))
const results = {}
const fail = (name, error) => { throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`) }
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const pngEvidence = async (bytes, name, expectedSize) => {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${name}: real PNG signature`)
  const sharp = (await import('sharp')).default
  const metadata = await sharp(bytes).metadata()
  assert.ok(metadata.width > 0 && metadata.height > 0, `${name}: nonzero decoded dimensions`)
  if (expectedSize) assert.deepEqual([metadata.width, metadata.height], expectedSize, `${name}: expected image dimensions`)
  const { data, info } = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.equal(info.channels, 4, `${name}: decoded sRGB plus alpha`)
  assert.equal(data.length, info.width * info.height * info.channels, `${name}: complete decoded pixels`)
  let nonWhitePixels = 0
  const min = [255,255,255], max = [0,0,0]
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i + 3] === 0) continue
    if (Math.min(data[i], data[i + 1], data[i + 2]) < 220) nonWhitePixels++
    for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], data[i + c]); max[c] = Math.max(max[c], data[i + c]) }
  }
  const channelRange = max.map((v,c) => v - min[c])
  assert.ok(nonWhitePixels > 50 && Math.max(...channelRange) > 32, `${name}: actual nonblank, varying image content`)
  return { bytes: bytes.length, width: metadata.width, height: metadata.height, nonWhitePixels, channelRange }
}

/** Minimal OOXML builders; the reader must accept what ordinary Office produces. */
const xlsxOf = (sheets) => {
  const z = new JSZip()
  z.file('[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`)
  z.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
  z.file('xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`)
  z.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`)
  sheets.forEach((s, i) => {
    const rows = s.rows.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t>${cell}</t></is></c>`).join('')}</row>`).join('')
    z.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`)
  })
  return z.generateAsync({ type: 'nodebuffer' })
}

/** Preserve a genuine private-Office DOCX container; replace only its test body. */
const paginateDocx = async (bytes, pages) => {
  const zip = await JSZip.loadAsync(bytes)
  const original = await zip.file('word/document.xml').async('string')
  const document = new DOMParser().parseFromString(original, 'application/xml')
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const body = document.getElementsByTagNameNS(word, 'body')[0]
  assert.ok(body, 'genuine DOCX must contain the Word body')
  const section = Array.from(body.childNodes).find(node => node.localName === 'sectPr')?.cloneNode(true)
  while (body.firstChild) body.removeChild(body.firstChild)
  for (const [index, text] of pages.entries()) {
    const paragraph = document.createElementNS(word, 'w:p')
    const run = document.createElementNS(word, 'w:r')
    if (index) {
      const pageBreak = document.createElementNS(word, 'w:br')
      pageBreak.setAttributeNS(word, 'w:type', 'page')
      run.appendChild(pageBreak)
    }
    const content = document.createElementNS(word, 'w:t')
    content.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
    content.appendChild(document.createTextNode(text))
    run.appendChild(content); paragraph.appendChild(run); body.appendChild(paragraph)
  }
  if (section) body.appendChild(section)
  const xml = new XMLSerializer().serializeToString(document)
  const parsed = new DOMParser().parseFromString(xml, 'application/xml')
  assert.equal(parsed.getElementsByTagNameNS(word, 'br').length, pages.length - 1)
  assert.equal(parsed.getElementsByTagName('parsererror').length, 0)
  zip.file('word/document.xml', xml)
  return zip.generateAsync({ type: 'nodebuffer' })
}

try {
  // ---- fixtures -------------------------------------------------------------
  // Real Office files are produced by the private LibreOffice itself (the same conversion
  // the client uses), so the reader is tested against genuine output, not fixtures.
  const sourceText = join(workspace, '会议纪要.txt')
  await writeFile(sourceText, '项目经费管理办法摘录\n合同金额100万元，批复金额100万元。\n验收由第三方机构执行。', 'utf8')
  await writeFile(join(workspace, '台账源.csv'), '\ufeff序号,事项,金额\n1,设备采购,50万元\n2,差旅费,3万元', 'utf8')
  const convert = async (source, format, name) => {
    const produced = await officeConvert(runtimePaths(RUNTIME), source, format, join(root, 'conv-' + format))
    await copyFile(produced, join(workspace, name))
    return join(workspace, name)
  }
  const docxPath = await convert(sourceText, 'docx', '合同纪要.docx')
  await convert(sourceText, 'doc', '合同纪要.doc')
  await convert(sourceText, 'pdf', '合同纪要.pdf')
  await convert(join(workspace, '台账源.csv'), 'xlsx', '台账.xlsx')
  await convert(join(workspace, '台账源.csv'), 'xls', '台账.xls')
  const docxBytes = await readFile(docxPath)
  const paginationName = '双页多语资料.docx'
  const paginationPages = [
    '第一页审计资料 PAGE-ONE English contract. Café naïve Straße München España.',
    '第二页验收资料 PAGE-TWO English acceptance. Ελληνικά Русский.',
  ]
  await writeFile(join(workspace, paginationName), await paginateDocx(docxBytes, paginationPages))
  const paginationSourceHash = await sha256(join(workspace, paginationName))
  const paginationPdf = await officeConvert(runtimePaths(RUNTIME), join(workspace, paginationName), 'pdf', join(root, 'conv-pagination-pdf'))
  await copyFile(paginationPdf, join(workspace, '双页多语资料.pdf'))
  // Parser edge cases on top of the real files: a second worksheet and a hand-built pptx.
  await writeFile(join(workspace, '事项.xlsx'), await xlsxOf([
    { name: '事项表', rows: [['序号', '事项名称', '审计问题'], ['1', '经费审批', '审批程序是否完整'], ['2', '招标合规', '是否按规定招标']] },
    { name: '说明页', rows: [['本表仅用于测试，第二工作表不应被当作事项']] },
  ]))
  // Valid flat ODF presentation: LibreOffice produces real PPT/PPTX containers.
  const presentation = join(root, '合成汇报.fodp')
  await writeFile(presentation, `<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:body><office:presentation>${['预算执行情况', '未发现问题'].map((text, i) => `<draw:page draw:name="Slide${i + 1}"><draw:frame draw:name="Text${i + 1}" svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="5cm"><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame></draw:page>`).join('')}</office:presentation></office:body></office:document>`)
  await convert(presentation, 'pptx', '汇报.pptx')
  await convert(presentation, 'ppt', '汇报.ppt')
  for (const name of ['合同纪要.doc', '台账.xls', '汇报.ppt']) assert.equal((await readFile(join(workspace, name))).subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1', `${name} must be real binary OLE Office format`)
  await writeFile(join(workspace, '说明.txt'), '第一行：项目概况\n第二行：合同金额100万元。', 'utf8')
  for (const ext of ['md', 'markdown']) await writeFile(join(workspace, `说明.${ext}`), '# 合成说明\n\n合同金额100万元。', 'utf8')
  // A GB18030 text file: encoding must be detected, not mojibake.
  // Python str.encode('gb18030') produces these fixed bytes; no runtime encoder dependency.
  await writeFile(join(workspace, '旧编码.txt'), Buffer.from('c0facab7cec4bcfea3babacfcdacbdf0b6ee313030cdf2d4aaa1a3', 'hex'))

  // The shipped shaded jar already contains this project's test FixtureMain.
  // Generate a genuine OFD via OFDRW layout; no external sample, renamed bytes or new dependency.
  const ofdText = '合成审计凭证：合同金额100万元。仅用于格式矩阵测试。'
  const components = runtimePaths(RUNTIME)
  execFileSync(components.java, ['-Djava.awt.headless=true', '-Dfile.encoding=UTF-8',
    '-cp', components.ofdJar, 'cn.dsh.audit.ofd.FixtureMain',
    join(workspace, '样例.ofd'), ofdText], { cwd: root, stdio: 'pipe', timeout: 60000 })

  // Extension compatibility only: 内层.rar contains ZIP bytes, not genuine RAR.
  // A separate official fixture below covers real RAR bytes.
  const rarDir = join(root, 'rar-stage'); await mkdir(join(rarDir, '数据'), { recursive: true })
  await writeFile(join(rarDir, '内层说明.txt'), '内层压缩包中的说明：验收资料待补充。', 'utf8')
  await writeFile(join(rarDir, '数据', '明细.csv'), '\ufeff序号,金额\n1,100万元', 'utf8')
  // cwd-relative so the stored member paths keep their directory structure.
  await execFileSync(RUNTIME + '/7zip/7z.exe', ['a', '-tzip', '内层.zip', '内层说明.txt', join('数据', '明细.csv')], { cwd: rarDir, stdio: 'ignore' })
  const outer = new JSZip()
  outer.file('中文目录/合同纪要.docx', docxBytes)
  outer.file('内层.rar', await readFile(join(root, 'rar-stage', '内层.zip')))
  outer.file('nested/内层.zip', await readFile(join(rarDir, '内层.zip')))
  await writeFile(join(workspace, '资料包.zip'), await outer.generateAsync({ type: 'nodebuffer' }))

  // ---- T007: archive extraction --------------------------------------------
  const unpacked = await extractArchive(join(workspace, '资料包.zip'), join(workspace, '解包结果'), runtimePaths(RUNTIME))
  const archivePaths = [join(workspace, '资料包.zip'), join(workspace, '解包结果', '内层.rar'), join(workspace, '解包结果', 'nested', '内层.zip')]
  const originalHashes = await Promise.all(archivePaths.map(sha256))
  const renamedZip = await extractArchive(archivePaths[1], join(workspace, '内层rar按需解包'), runtimePaths(RUNTIME))
  const nestedZip = await extractArchive(archivePaths[2], join(workspace, '内层zip按需解包'), runtimePaths(RUNTIME))
  const nestedText = await readFile(join(workspace, '内层rar按需解包', '内层说明.txt'), 'utf8')
  assert.equal(nestedText, '内层压缩包中的说明：验收资料待补充。')
  assert.equal(await readFile(join(workspace, '内层zip按需解包', '数据', '明细.csv'), 'utf8'), '\ufeff序号,金额\n1,100万元')
  results.unpack = {
    files: unpacked.length,
    tree: unpacked.map(f => f.slice(workspace.length + 1)),
    hasChineseDir: unpacked.some(f => f.includes('中文目录') && f.endsWith('.docx')),
    zipBytesWithRarExtension: renamedZip.some(f => f.endsWith('内层说明.txt')),
    archiveFormats: { outer: 'ZIP', nested: 'ZIP', rarExtension: 'ZIP bytes named .rar' },
    nestedZip: nestedZip.some(f => f.replace(/\\/g, '/').endsWith('数据/明细.csv')),
    nestedText,
  }
  // Real tool contract: reuse the existing destination, including locally edited content.
  const edited = join(workspace, '解包结果', '中文目录', '合同纪要.docx')
  const sentinel = 'synthetic sentinel: preserve this edited destination on retry'
  await writeFile(edited, sentinel)
  const reused = await extractArchive(archivePaths[0], join(workspace, '解包结果'), runtimePaths(RUNTIME))
  assert.equal(await readFile(edited, 'utf8'), sentinel)
  assert.ok(reused.includes(edited))
  assert.deepEqual(await Promise.all(archivePaths.map(sha256)), originalHashes)
  results.unpackReuse = { returnedExistingFile: true, editedSentinelPreserved: true, sourceArchiveSha256Unchanged: true }
  const uu = await readFile(fileURLToPath(new URL('./fixtures/test_read_format_rar_subblock.rar.uu', import.meta.url)), 'utf8')
  const decoded = []
  for (const line of uu.split(/\r?\n/).slice(1)) {
    if (line === 'end') break
    const length = (line.charCodeAt(0) - 32) & 63; const row = []
    for (let i = 1; row.length < length; i += 4) {
      const a = (line.charCodeAt(i) - 32) & 63, b = (line.charCodeAt(i + 1) - 32) & 63
      const c = (line.charCodeAt(i + 2) - 32) & 63, d = (line.charCodeAt(i + 3) - 32) & 63
      row.push((a << 2) | (b >> 4), ((b & 15) << 4) | (c >> 2), ((c & 3) << 6) | d)
    }
    decoded.push(...row.slice(0, length))
  }
  const trueRar = join(workspace, '官方合成.rar'); await writeFile(trueRar, Buffer.from(decoded))
  assert.equal((await readFile(trueRar)).subarray(0, 7).toString('hex'), '526172211a0700')
  const rarHash = await sha256(trueRar)
  const rarFiles = await extractArchive(trueRar, join(workspace, '真实RAR解包'), runtimePaths(RUNTIME))
  assert.equal(rarFiles.length, 1)
  assert.equal(await readFile(join(workspace, '真实RAR解包', 'test.txt'), 'utf8'), 'test text document\r\n')
  assert.equal(await sha256(trueRar), rarHash)
  results.genuineRar = { officialFixture: 'libarchive subblock', bytes: decoded.length, extractedFiles: 1, contentVerified: true, sourceSha256: rarHash, chineseNames: 'NOT_COVERED' }
  // A path escape must be rejected, not partially extracted.
  const evil = new JSZip(); evil.file('../逃逸.txt', 'x')
  await writeFile(join(workspace, '恶意.zip'), await evil.generateAsync({ type: 'nodebuffer' }))
  try {
    await extractArchive(join(workspace, '恶意.zip'), join(workspace, '恶意解包'), runtimePaths(RUNTIME))
    results.pathEscapeRejected = false
  } catch (e) { results.pathEscapeRejected = e.code === 'INVALID_ARCHIVE_PATH' }

  // ---- T005: prepared original stays put; uploads dir untouched by unpack ---
  const copy = await copyFile(join(workspace, '资料包.zip'), join(workspace, '原始资料', '资料包.zip'))
  results.uploadPreserved = await sha256(join(workspace, '原始资料', '资料包.zip')) === await sha256(join(workspace, '资料包.zip')) && copy === undefined

  // ---- T006: the reading matrix --------------------------------------------
  const read = async (path, options) => (await reader.read(workspace, path, options))
  // This specifically exercises the retained Office font/rendering resources after trimming.
  const paginationText = await read(paginationName)
  for (const text of paginationPages) assert.ok((paginationText.text ?? '').normalize('NFC').includes(text), 'original DOCX reader preserves multilingual text')
  let evidenceDirectory = null
  if (process.env.DSH_AUDIT_FORMAT_EVIDENCE) {
    evidenceDirectory = resolve(process.env.DSH_AUDIT_FORMAT_EVIDENCE)
    const location = relative(root, evidenceDirectory)
    assert.ok(isAbsolute(location) || location === '..' || location.startsWith('..' + sep), 'retained evidence must be outside disposable fixtures')
    await mkdir(evidenceDirectory) // Must be new: never replace an earlier verification artifact.
    await copyFile(join(workspace, '双页多语资料.pdf'), join(evidenceDirectory, 'office-two-pages.pdf'))
  }
  const paginationEvidence = []
  for (const page of [1, 2]) {
    const text = await read('双页多语资料.pdf', { page })
    assert.equal(text.pageCount, 2, 'forced Office page break produces exactly two PDF pages')
    const actual = (text.text ?? '').normalize('NFC').replace(/\s+/g, '')
    assert.ok(actual.includes(paginationPages[page - 1].normalize('NFC').replace(/\s+/g, '')), `PDF page ${page} retains Chinese, English and foreign characters`)
    assert.ok(!actual.includes(page === 1 ? 'PAGE-TWO' : 'PAGE-ONE'), 'different page markers cannot leak across the forced page break')
    const image = await read(paginationName, { page, mode: 'image' })
    assert.equal(image.page, page); assert.equal(image.pageCount, 2)
    assert.ok(image.imagePath, 'Office conversion returns the actual requested page image')
    const bytes = await readFile(image.imagePath)
    const png = await pngEvidence(bytes, `two-page DOCX page ${page}`)
    let retainedPng = null
    if (evidenceDirectory) {
      retainedPng = join(evidenceDirectory, `office-page-${page}.png`)
      await copyFile(image.imagePath, retainedPng)
    }
    paginationEvidence.push({ page, marker: page === 1 ? 'PAGE-ONE' : 'PAGE-TWO', png: { ...png, sha256: createHash('sha256').update(bytes).digest('hex'), retainedPath: retainedPng } })
  }
  assert.notEqual(paginationEvidence[0].png.sha256, paginationEvidence[1].png.sha256, 'two actual page renderings must differ')
  assert.equal(await sha256(join(workspace, paginationName)), paginationSourceHash, 'reading and private Office conversion preserve original DOCX bytes')
  results.docxPagination = { pageCount: 2, forcedPageBreak: true, multilingualTextVerified: true, sourceSha256Unchanged: true,
    sourceSha256: paginationSourceHash, pdfSha256: await sha256(join(workspace, '双页多语资料.pdf')), pages: paginationEvidence,
    evidenceDirectory, glyphVisualReview: 'NOT_RUN; text and nonblank rendering verified, retained PDF/PNGs available for visual review when requested' }
  const rows = read('事项.xlsx').then(r => { results.xlsx = {
    sheets: r.sheets.map(s => s.name),
    cellCount: r.totalCells,
    firstItemCell: r.cells.find(c => c.display === '经费审批')?.display ?? 'MISSING',
    note: (r.note ?? '').includes('cachedMissing'),
  } }).catch(e => fail('xlsx', e))

  const doc = read('合同纪要.docx').then(r => { results.docx = {
    hasAmount: (r.text ?? '').includes('合同金额100万元'),
    locator: r.locator, totalChars: r.totalChars,
  } }).catch(e => fail('docx', e))

  const ppt = read('汇报.pptx', { page: 2 }).then(r => { results.pptx = {
    page: r.page, pageCount: r.pageCount,
    hasConclusion: (r.text ?? '').includes('未发现问题'),
  } }).catch(e => fail('pptx', e))

  const pdf = read('合同纪要.pdf').then(r => { results.pdf = {
    page: r.page, pageCount: r.pageCount,
    hasAmount: (r.text ?? '').replace(/\s+/g, '').includes('合同金额100万元'),
    warnsAboutStamp: (r.note ?? '').includes('印章'),
  } }).catch(e => fail('pdf', e))

  const ofd = read('样例.ofd').then(async r => {
    const hasChineseText = (r.text ?? '').replace(/\s+/g, '').includes(ofdText)
    assert.equal(hasChineseText, true, 'Native OFDRW must extract the generated Chinese text')
    assert.equal(r.pageCount, 1, 'Synthetic OFD must contain one real page')
    const rendered = await read('样例.ofd', { page: 1, mode: 'image' })
    assert.ok(rendered.imagePath, 'Native OFDRW must produce a page image')
    const bytes = await readFile(rendered.imagePath)
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Rendered OFD page must be PNG')
    const nativeCanvas = await import('@napi-rs/canvas')
    const image = await nativeCanvas.loadImage(bytes)
    const page = nativeCanvas.createCanvas(image.width, image.height)
    const pixelsContext = page.getContext('2d'); pixelsContext.drawImage(image, 0, 0)
    const pixels = pixelsContext.getImageData(0, 0, image.width, image.height).data
    let nonWhitePixels = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 0 && Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 220) nonWhitePixels++
    }
    assert.ok(nonWhitePixels > 50, 'Rendered Chinese OFD must not be a blank page')
    results.ofd = { generatedBy: 'cn.dsh.audit.ofd.FixtureMain / OFDRW OFDDoc',
      page: r.page, pageCount: r.pageCount, locator: r.locator,
      hasChineseText, textLength: (r.text ?? '').length, nativeRenderedPng: true,
      imageWidth: image.width, imageHeight: image.height, nonWhitePixels,
      glyphVisualReview: 'NOT_RUN; text extraction and nonblank rendering verified separately' }
  }).catch(e => fail('ofd', e))

  const txt = read('说明.txt').then(r => { results.txt = { hasLine: (r.text ?? '').includes('第二行'), nextOffset: r.nextOffset !== null } }).catch(e => fail('txt', e))
  const csv = read('台账源.csv').then(r => { results.csv = {
    rowCount: r.rowCount, amount: r.rows.find(x => x.cells[1] === '设备采购')?.cells[2] ?? 'MISSING',
  } }).catch(e => fail('csv', e))

  // PNG page image: the visual chain input (no OCR locally; DSH read_image comes next).
  const canvas = await import('@napi-rs/canvas')
  const c = canvas.createCanvas(1200, 400); const ctx2d = c.getContext('2d')
  ctx2d.fillStyle = '#fff'; ctx2d.fillRect(0, 0, 1200, 400)
  ctx2d.fillStyle = '#111'; ctx2d.font = '28px sans-serif'
  ctx2d.fillText('合同编号 HT-2026-001  金额：100万元', 40, 120)
  ctx2d.fillStyle = '#c00'; ctx2d.beginPath(); ctx2d.arc(1000, 200, 60, 0, Math.PI * 2); ctx2d.fill()
  await writeFile(join(workspace, '扫描页.png'), c.toBuffer('image/png'))
  const png = read('扫描页.png').then(r => { results.image = {
    locator: r.locator, producedPageImage: Boolean(r.imagePath),
    imagePathInsideWorkspace: (r.imagePath ?? '').startsWith(workspace + '\\.audit-temp-') || (r.imagePath ?? '').includes('.audit-temp-'),
  } }).catch(e => fail('png', e))

  // ---- T008 support: a converted copy must be labelled, original untouched --
  const legacy = read('旧编码.txt').then(r => { results.legacyEncoding = { encodingFixture: 'GB18030 fixed hex', hasText: (r.text ?? '').includes('历史文件：合同金额100万元。') } }).catch(e => fail('gb18030', e))
  await Promise.all([rows, doc, ppt, pdf, ofd, txt, csv, png, legacy])
  results.additionalFormats = {}
  for (const name of ['合同纪要.doc', '台账.xls', '台账.xlsx', '汇报.ppt', '汇报.pptx', '合同纪要.pdf', '说明.md', '说明.markdown']) {
    const source = join(workspace, name), hash = await sha256(source)
    const r = await read(name, /\.pptx?$/.test(name) ? { page: 2 } : {})
    if (/\.xlsx?$/.test(name)) assert.ok(r.cells.some(c => c.display === '设备采购'))
    else assert.ok((r.text ?? '').replace(/\s+/g, '').includes(/\.pptx?$/.test(name) ? '未发现问题' : '合同金额100万元'))
    if (/\.(doc|xls|xlsx|ppt|pptx|pdf)$/.test(name)) {
      const image = await read(name, { mode: 'image' }); assert.ok(image.imagePath)
      await pngEvidence(await readFile(image.imagePath), name)
    }
    assert.equal(await sha256(source), hash)
    results.additionalFormats[name] = { nativeTextVerified: true, sourceSha256Unchanged: true, imageVerified: /\.(doc|xls|xlsx|ppt|pptx|pdf)$/.test(name) }
  }
  const sharp = (await import('sharp')).default
  const pngBytes = await readFile(join(workspace, '扫描页.png'))
  for (const [ext, format] of [['jpg','jpeg'],['jpeg','jpeg'],['webp','webp'],['tif','tiff'],['tiff','tiff'],['gif','gif']]) await writeFile(join(workspace, `扫描页.${ext}`), await sharp(pngBytes).toFormat(format).toBuffer())
  // Genuine uncompressed BMP24, bottom-up BGR rows with four-byte padding.
  const width = 64, height = 48, stride = Math.ceil(width * 3 / 4) * 4
  const bmp = Buffer.alloc(54 + stride * height); bmp.write('BM'); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(width, 18); bmp.writeInt32LE(height, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28); bmp.writeUInt32LE(stride * height, 34)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = 54 + y * stride + x * 3; bmp[at] = x * 4; bmp[at + 1] = y * 5; bmp[at + 2] = 180 }
  await writeFile(join(workspace, '扫描页.bmp'), bmp)
  for (const ext of ['png','jpg','jpeg','webp','tif','tiff','gif','bmp']) {
    const name = `扫描页.${ext}`, source = join(workspace, name), before = await sha256(source)
    const r = await read(name, { mode: 'image' }); assert.ok(r.imagePath)
    const normalized = await readFile(r.imagePath)
    const evidence = await pngEvidence(normalized, name, ext === 'bmp' ? [64,48] : [1200,400])
    assert.equal(await sha256(source), before)
    results.additionalFormats[name] = { producedPng: true, sourceSha256Unchanged: true, imageEvidence: evidence }
  }
  const before = await sha256(join(workspace, '合同纪要.docx'))
  const converted = await reader.read(workspace, '合同纪要.docx', { mode: 'image' })
  assert.ok(converted.imagePath, 'Office image mode must return an actual rendered page')
  await pngEvidence(await readFile(converted.imagePath), '合同纪要.docx image mode')
  results.conversionKeepsOriginal = await sha256(join(workspace, '合同纪要.docx')) === before
  for (const [name, value] of Object.entries({
    chineseArchiveDir: results.unpack.hasChineseDir, explicitRenamedZip: results.unpack.zipBytesWithRarExtension,
    explicitNestedZip: results.unpack.nestedZip, pathEscapeRejected: results.pathEscapeRejected,
    uploadPreserved: results.uploadPreserved, xlsxItemCell: results.xlsx.firstItemCell === '经费审批',
    xlsxBothSheets: results.xlsx.sheets.includes('事项表') && results.xlsx.sheets.includes('说明页'),
    docxText: results.docx.hasAmount, pptxText: results.pptx.hasConclusion,
    pptxSecondPage: results.pptx.page === 2 && results.pptx.pageCount === 2,
    pdfText: results.pdf.hasAmount, textFile: results.txt.hasLine,
    csvAmount: results.csv.amount === '50万元', csvRows: results.csv.rowCount >= 2,
    producedPageImage: results.image.producedPageImage, imageWithinTemp: results.image.imagePathInsideWorkspace,
    actualGb18030: results.legacyEncoding.hasText, originalSha256UnchangedAfterConversion: results.conversionKeepsOriginal,
  })) assert.equal(value, true, `Matrix behavior failed: ${name}`)
  await reader.dispose()
  console.log(JSON.stringify(results, null, 2))
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
}
