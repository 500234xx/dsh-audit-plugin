/** Synthetic native TIFF frame / OFD page contract test; no model, OCR or downloads. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import JSZip from 'jszip'
import { DocumentReader } from '../lib/io/reader.js'
import { runtimePaths } from '../lib/io/process.js'

if (!process.argv[2]) throw Error('usage: node scripts/multipage-format-check.mjs <actual-private-runtime-root>')
const runtimeRoot = resolve(process.argv[2]), runtime = runtimePaths(runtimeRoot)
const workspace = await mkdtemp(join(tmpdir(), 'audit-multipage-'))
const reader = new DocumentReader(runtime)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const sourceHash = async path => digest(await readFile(path))
// Baseline TIFF II/42, two linked IFDs, uncompressed chunky RGB strips.
// Avoid relying on an unverified Sharp raw.pageHeight constructor option.
function twoPageTiff() {
  const width = 64, height = 48, samples = width * height * 3
  const count = 11, ifdSize = 2 + count * 12 + 4
  const ifds = [8, 8 + ifdSize], bits = [8 + ifdSize * 2, 14 + ifdSize * 2]
  const strips = [bits[1] + 6, bits[1] + 6 + samples]
  const out = Buffer.alloc(strips[1] + samples)
  out.write('II'); out.writeUInt16LE(42, 2); out.writeUInt32LE(ifds[0], 4)
  for (let page = 0; page < 2; page++) {
    out.writeUInt16LE(count, ifds[page])
    const entries = [[256,4,1,width],[257,4,1,height],[258,3,3,bits[page]],
      [259,3,1,1],[262,3,1,2],[273,4,1,strips[page]],[277,3,1,3],
      [278,4,1,height],[279,4,1,samples],[284,3,1,1],[297,3,2,page | (2 << 16)]]
    entries.forEach(([tag,type,n,value], index) => {
      const at = ifds[page] + 2 + index * 12
      out.writeUInt16LE(tag, at); out.writeUInt16LE(type, at + 2)
      out.writeUInt32LE(n, at + 4); out.writeUInt32LE(value, at + 8)
    })
    out.writeUInt32LE(page === 0 ? ifds[1] : 0, ifds[page] + 2 + count * 12)
    for (let channel = 0; channel < 3; channel++) out.writeUInt16LE(8, bits[page] + channel * 2)
    const rgb = page === 0 ? [240,20,20] : [20,40,240]
    for (let pixel = 0; pixel < samples; pixel += 3) rgb.forEach((v,c) => { out[strips[page] + pixel + c] = v })
  }
  return out
}
async function imageEvidence(result, label) {
  assert.ok(result.imagePath, `${label}: actual native output path`)
  const png = await readFile(result.imagePath)
  assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a')
  const { data, info } = await sharp(png).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.ok(info.width > 0 && info.height > 0)
  const sums = [0,0,0]; let nonWhitePixels = 0
  for (let i = 0; i < data.length; i += 3) {
    if (Math.min(data[i],data[i+1],data[i+2]) < 220) nonWhitePixels++
    sums.forEach((_,c) => { sums[c] += data[i+c] })
  }
  assert.ok(nonWhitePixels > 50, `${label}: actual nonblank page pixels`)
  return { width: info.width, height: info.height, rgbMean: sums.map(s => s / (info.width * info.height)), rawSha256: digest(data), pngBytes: png.length, nonWhitePixels }
}
try {
  const results = { synthetic: true, runtimeRoot, modelCalls: 0, tiff: {} }
  for (const extension of ['tif','tiff']) {
    const name = `双页.${extension}`, path = join(workspace, name)
    await writeFile(path, twoPageTiff()); const original = await sourceHash(path)
    const metadata = await sharp(path, { animated: true }).metadata()
    assert.equal(metadata.pages, 2, `${extension}: actual two IFD pages`)
    const pages = []
    for (const page of [1,2]) {
      const result = await reader.read(workspace, name, { page, mode: 'image' })
      assert.equal(result.page, page); assert.equal(result.pageCount, 2)
      const evidence = await imageEvidence(result, `${extension} frame ${page}`)
      assert.deepEqual([evidence.width,evidence.height], [64,48]); pages.push(evidence)
    }
    assert.notEqual(pages[0].rawSha256,pages[1].rawSha256)
    assert.ok(pages[0].rgbMean[0] > 230 && pages[0].rgbMean[2] < 30, 'frame1 must be synthetic red')
    assert.ok(pages[1].rgbMean[2] > 230 && pages[1].rgbMean[0] < 30, 'frame2 must be synthetic blue, not frame1')
    await assert.rejects(reader.read(workspace,name,{page:3,mode:'image'}), error => error.code === 'PAGE_RANGE')
    assert.equal(await sourceHash(path), original)
    results.tiff[extension] = { pageCount:2, pages, frame2Distinct:true, boundaryRejected:'PAGE_RANGE', originalSha256:original, originalUnchanged:true }
  }
  const name = '多页合成.ofd', path = join(workspace,name)
  const text = Array.from({length:240},(_,i) => `合成编号${String(i+1).padStart(4,'0')}：本行合同金额100元，仅用于多页测试。`).join('\n')
  execFileSync(runtime.java,['-Djava.awt.headless=true','-Dfile.encoding=UTF-8','-cp',runtime.ofdJar,'cn.dsh.audit.ofd.FixtureMain',path,text],{cwd:workspace,stdio:'pipe',timeout:60000})
  const original = await sourceHash(path)
  const zip = await JSZip.loadAsync(await readFile(path))
  const documentPath = Object.keys(zip.files).find(p => /\/Document\.xml$/.test(p))
  assert.ok(documentPath, 'Genuine OFDRW Document.xml exists')
  const document = await zip.file(documentPath).async('string')
  const zipPageCount = (document.match(/<(?:\w+:)?Page\s/g) ?? []).length
  assert.ok(zipPageCount > 1, 'FixtureMain automatic layout must really overflow to multiple pages')
  const pages = []
  for (const page of [1,2]) {
    const native = await reader.read(workspace,name,{page,mode:'text',length:24000})
    assert.equal(native.page,page); assert.equal(native.pageCount,zipPageCount)
    const markers = [...(native.text ?? '').matchAll(/合成编号\s*(\d{4})/g)].map(m => m[1])
    assert.ok(markers.length > 0, `OFD page ${page}: page-specific synthetic text markers`)
    const image = await reader.read(workspace,name,{page,mode:'image'})
    assert.equal(image.page,page); assert.equal(image.pageCount,zipPageCount)
    pages.push({page,markers,textSha256:digest(Buffer.from(native.text)),image:await imageEvidence(image,`OFD page ${page}`)})
  }
  assert.ok(pages[0].markers.includes('0001'))
  assert.ok(!pages[1].markers.includes('0001'), 'OFD page2 must not return page1 text')
  assert.notEqual(pages[0].textSha256,pages[1].textSha256)
  assert.notEqual(pages[0].image.rawSha256,pages[1].image.rawSha256)
  await assert.rejects(reader.read(workspace,name,{page:zipPageCount+1,mode:'text'}),error => error.code === 'CONVERSION_FAILED' && /page out of range/.test(error.message))
  assert.equal(await sourceHash(path),original)
  results.ofd = {generatedBy:'existing FixtureMain automatic Paragraph pagination',pageCount:zipPageCount,pages,page2Distinct:true,boundaryRejected:'CONVERSION_FAILED / page out of range',originalSha256:original,originalUnchanged:true,glyphVisualReview:'NOT_RUN'}
  console.log(JSON.stringify(results,null,2))
} finally {
  await reader.dispose()
  await rm(workspace,{recursive:true,force:true,maxRetries:20,retryDelay:50})
}
