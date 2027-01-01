import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { getSupabaseAdmin } from '@/lib/supabase'
import { calcPrice, calcDays, normalizeSettings, calcPriceFDM, calcPriceV2, ACTIVE_STATUSES, METHODS, krw, priceBreakdown, normalizeShippingTiers, freeShipThreshold, computeShipFeeFromItems } from '@/lib/constants'
import { Resend } from 'resend'
import crypto from 'crypto'

const resend = new Resend(process.env.RESEND_API_KEY || 're_missing_key')

// 서버에서 파일별 계산 근거를 생성(고객 페이지 버전/캐시와 무관하게 항상 저장)
function buildCalc(fl: any, options: any): any {
  const method = fl.method
  const cfg = options?.[method]
  const vol = parseFloat(fl.vol) || 0
  const qty = parseInt(fl.qty) || 1
  const manual = fl.manualReview === true
  if (!cfg || manual || !vol) return null
  const mat = (cfg.materials || []).find((m: any) => m.name === fl.material)
  const qual = (cfg.qualities || []).find((q: any) => q.name === fl.quality)
  if (!mat || !qual) return null
  const density = Number(mat.density) || 1
  const coeff = Number(mat.coefficient) || 0
  const minPrice = Number(mat.minPrice) || 0
  const factor = Number(qual.factor) || 1
  const infill = qual.infill != null ? Number(qual.infill) : 100
  const r2 = (n: number) => Math.round(n * 100) / 100

  if (method === 'FDM') {
    const surf = Number(fl.surfaceArea) || 0
    const tEff = Number(cfg.shellThickness) > 0 ? Number(cfg.shellThickness) : 1.1
    const kLoss = Number(cfg.lossFactor) > 0 ? Number(cfg.lossFactor) : 1.04
    const alpha = Math.min(Math.max(infill, 0), 100) / 100
    let vShell = surf * (Math.max(tEff, 0) / 10)
    if (vShell > vol) vShell = vol
    const vInfill = Math.max(vol - vShell, 0)
    const mass = density * (vShell + vInfill * alpha) * qty * kLoss
    const price = Math.max(calcPriceFDM(vol, surf, density, coeff, qty, factor, infill, tEff, kLoss), minPrice)
    return { method: 'FDM', volume: vol, surfaceArea: surf, infill, shellThickness: tEff, lossFactor: kLoss,
      density, coefficient: coeff, factor, qty, vShell: r2(vShell), vInfill: r2(vInfill), mass: r2(mass), minPrice, price }
  }
  const price = Math.max(calcPriceV2(vol, density, coeff, qty, factor, infill / 100), minPrice)
  return { method, volume: vol, density, coefficient: coeff, factor, qty,
    materialRatio: infill, mass: r2(vol * density * qty), minPrice, price }
}

// 이메일 HTML에 들어가는 사용자 입력값 이스케이프(주입 방지)
const esc = (v: any) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c] as string))

// 고객 확인 번호(추측하기 어려운 10자리). 헷갈리는 문자(0,O,1,I,L) 제외.
function genTrackingCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(10)
  let s = ''
  for (let i = 0; i < 10; i++) s += alphabet[bytes[i] % alphabet.length]
  return s
}

// 견적 번호 생성
async function getNextQuoteNo(): Promise<string> {
  const supabaseAdmin = getSupabaseAdmin()
  const { count } = await supabaseAdmin
    .from('quotes')
    .select('*', { count: 'exact', head: true })
  const n = (count ?? 0) + 1
  return `Q-${String(n).padStart(3, '0')}`
}

// ── POST: 새 견적 접수 ──────────────────────────────────
export async function POST(req: NextRequest) {
  try {
    const supabaseAdmin = getSupabaseAdmin()
    const body = await req.json()

    const name     = body.name as string
    const email    = body.email as string
    const company  = body.company as string
    const phone    = body.phone as string
    const address  = (body.address as string) || ''
    const note     = body.note as string
    const method   = body.method as string
    const material = body.material as string
    const color    = body.color as string
    const quality  = body.quality as string
    const qty      = parseInt(body.qty)
    const infill   = parseInt(body.infill) || 20
    const qm       = parseFloat(body.qm) || 1.0
    const vol      = parseFloat(body.vol) || 0
    const fileName = body.fileName as string | null

    // 자동 견적가 (견적번호와 무관하게 먼저 계산)
    const clientAutoPrice = (body.auto_price !== null && body.auto_price !== undefined && body.auto_price !== '')
      ? Number(body.auto_price) : null
    const auto_price = clientAutoPrice != null
      ? clientAutoPrice
      : (vol > 0 ? calcPrice(method, vol, qm, qty, infill) : null)

    const isUnique = (e: any) => !!e && (e.code === '23505' || /duplicate|unique/i.test(e.message || ''))

    // 업로드 파일 목록(여러 개 지원). 없으면 단일 fileName 으로 폴백.
    const rawFiles: any[] = Array.isArray(body.files) && body.files.length
      ? body.files
      : (fileName ? [{ fileName, method, material, color, quality, qty, vol, sizeX: body.sizeX, sizeY: body.sizeY, sizeZ: body.sizeZ, note: '', price: auto_price }] : [])

    // 계산 근거를 서버에서 생성하기 위해 현재 옵션 설정 로드
    let printOptions: any = {}
    try {
      const { data: setRow } = await supabaseAdmin.from('settings').select('value').eq('key', 'print_options').single()
      printOptions = normalizeSettings(setRow?.value || {})
    } catch { printOptions = {} }

    // 접수 마감 확인(방식별) — 현재 진행 중(배송준비 미만) 작업 수가 방식별 마감 기준 이상이면 차단
    try {
      // 이번 요청에 포함된 방식들
      const reqMethods = new Set<string>()
      for (const fl of rawFiles) if (fl?.method) reqMethods.add(String(fl.method))
      // 마감 기준이 설정된 방식만 검사
      const methodsToCheck = Array.from(reqMethods).filter(m => Number(printOptions?.[m]?.capacityLimit) > 0)
      if (methodsToCheck.length) {
        const { data: activeRows } = await supabaseAdmin
          .from('quotes')
          .select('method, items, status')
          .is('deleted_at', null)
          .in('status', ACTIVE_STATUSES)
        // 방식별 진행 중 건수(견적서 1건 기준)
        const active: Record<string, number> = {}
        for (const q of activeRows || []) {
          const ms = new Set<string>()
          if (q.method) ms.add(String(q.method))
          if (Array.isArray(q.items)) for (const it of q.items) if (it?.method) ms.add(String(it.method))
          ms.forEach(mm => { active[mm] = (active[mm] || 0) + 1 })
        }
        const closed = methodsToCheck.filter(m => (active[m] || 0) >= Number(printOptions[m].capacityLimit))
        if (closed.length) {
          const labels = closed.map(m => METHODS[m]?.label || m).join(', ')
          return NextResponse.json(
            { error: `현재 ${labels} 방식은 작업량이 많아 접수가 마감되었습니다. 잠시 후 다시 시도해 주세요.` },
            { status: 429 }
          )
        }
      }
    } catch { /* 마감 확인 실패 시 접수는 진행 */ }

    // 견적번호 생성 + 저장 (동시 접수로 번호가 겹치면 새 번호로 재시도)
    let data: any = null
    let quote_no = ''
    let file_name: string | null = null
    let storage_path: string | null = null
    let storagePaths: string[] = []
    let lastErr: any = null

    for (let attempt = 0; attempt < 6; attempt++) {
      quote_no = await getNextQuoteNo()

      const now = new Date()
      const yyyy = now.getFullYear().toString()
      const mm   = String(now.getMonth()+1).padStart(2,'0')
      const dd   = String(now.getDate()).padStart(2,'0')
      const dateStr = `${yyyy}${mm}${dd}`
      const displayName = name.replace(/[^a-zA-Z0-9가-힣_-]/g, '_')
      const asciiName = name.replace(/[^a-zA-Z0-9_-]/g, '') || `cust${Date.now().toString().slice(-4)}`

      // 파일별 정보 + 저장 경로 생성
      const itemsData = rawFiles.map((fl: any, idx: number) => {
        const fn = String(fl.fileName || `file${idx+1}.stl`)
        const ext = fn.split('.').pop()?.toLowerCase() || 'stl'
        const origName = fn.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9가-힣_-]/g, '_')
        const asciiOrig = origName.replace(/[^a-zA-Z0-9_-]/g, '') || `file${idx+1}`
        const display_name = `${dateStr}_${quote_no}_${displayName}_${origName}.${ext}`
        const storageFileName = `${idx+1}_${dateStr}_${quote_no}_${asciiName}_${asciiOrig}.${ext}`
        const path = `${yyyy}/${mm}/${dd}/${quote_no}/${storageFileName}`
        return {
          file_name: display_name,
          file_path: path,
          method: fl.method ?? method, material: fl.material ?? material,
          color: fl.color ?? color, quality: fl.quality ?? quality,
          qty: parseInt(fl.qty) || qty,
          vol: parseFloat(fl.vol) || 0,
          size_x: parseFloat(fl.sizeX) || null, size_y: parseFloat(fl.sizeY) || null, size_z: parseFloat(fl.sizeZ) || null,
          note: String(fl.note || ''),
          price: (fl.price !== null && fl.price !== undefined && fl.price !== '') ? Number(fl.price) : null,
          manualReview: fl.manualReview === true,
          objectCount: (fl.objectCount !== null && fl.objectCount !== undefined) ? Number(fl.objectCount) : null,
          surfaceArea: (fl.surfaceArea !== null && fl.surfaceArea !== undefined) ? Number(fl.surfaceArea) : null,
          warnings: Array.isArray(fl.warnings) ? fl.warnings.filter((w:any)=>typeof w==='string').slice(0,10) : [],
          orient: (fl.orient && typeof fl.orient === 'object') ? fl.orient : null,
          calc: (fl.calc && typeof fl.calc === 'object') ? fl.calc : buildCalc(fl, printOptions),
        }
      })
      const first = itemsData[0] || null
      file_name = first?.file_name ?? null
      storage_path = first?.file_path ?? null
      storagePaths = itemsData.map(d => d.file_path)

      const baseRow: any = {
        quote_no, name, email, company, phone, note,
        method, material, color, quality, qty, infill,
        vol_cm3: vol, file_name, file_path: storage_path, auto_price,
        size_x: parseFloat(body.sizeX) || null,
        size_y: parseFloat(body.sizeY) || null,
        size_z: parseFloat(body.sizeZ) || null,
        status: 'pending',
      }
      // 증빙(현금영수증/세금계산서) 정보 정리 — 필드 화이트리스트 + 길이 제한
      const billingData = (() => {
        const b = body.billing
        if (!b || typeof b !== 'object') {
          return { cashReceipt: false, taxInvoice: false, refundPolicyConfirmed: false }
        }
        const s = (x: any, max = 200) => (typeof x === 'string' ? x.trim().slice(0, max) : '')
        const cashReceipt = b.cashReceipt === true
        const taxInvoice = b.taxInvoice === true
        const out: any = { cashReceipt, taxInvoice, refundPolicyConfirmed: b.refundPolicyConfirmed === true }
        if (cashReceipt && b.cash && typeof b.cash === 'object') {
          out.cash = {
            purpose: b.cash.purpose === 'expense' ? 'expense' : 'income',
            number: s(b.cash.number, 50),
          }
        }
        if (taxInvoice && b.tax && typeof b.tax === 'object') {
          out.tax = {
            bizNo: s(b.tax.bizNo, 20),
            company: s(b.tax.company, 150),
            ceo: s(b.tax.ceo, 60),
            address: s(b.tax.address, 300),
            bizType: s(b.tax.bizType, 100),
            bizItem: s(b.tax.bizItem, 100),
            email: s(b.tax.email, 150),
            licensePath: s(b.tax.licensePath, 300) || null,
            licenseName: s(b.tax.licenseName, 200) || null,
          }
        }
        return out
      })()

      const fullRow = {
        ...baseRow, address,
        privacy_consent: body.privacy_consent === true,
        marketing_consent: body.marketing_consent === true,
        tracking_code: genTrackingCode(),
        items: itemsData,
        billing: billingData,
      }

      // 확장 컬럼 포함 저장 시도. 컬럼 누락 시 기본 필드로 재시도(견적 생성 보장).
      let res = await supabaseAdmin.from('quotes').insert(fullRow).select().single()
      if (res.error && !isUnique(res.error)) {
        console.warn('[API] 확장 컬럼 저장 실패 → 기본 필드로 재시도(마이그레이션 필요):', res.error.message)
        res = await supabaseAdmin.from('quotes').insert(baseRow).select().single()
      }
      if (res.error) {
        lastErr = res.error
        if (isUnique(res.error)) continue   // 번호 충돌 → 새 번호로 재시도
        throw res.error
      }
      data = res.data
      break
    }
    if (!data) throw lastErr || new Error('견적 생성에 실패했습니다.')

    // ── 고객 접수 확인 이메일 ──────────────────────────
    const fromEmail = process.env.FROM_EMAIL!
    const adminEmail = process.env.ADMIN_EMAIL!
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://3d-print-quote-kappa.vercel.app'

    console.log('[EMAIL] FROM:', fromEmail, '/ TO(고객):', email, '/ TO(관리자):', adminEmail, '/ SITE:', siteUrl)

    // 배송비(무게 구간) 계산 — 접수 확인 메일 금액 표기용(출력비·부가세·배송비·합계)
    let shipTiersVal: any = undefined, freeAtVal = 0
    try {
      const { data: shipRow } = await supabaseAdmin.from('settings').select('value').eq('key', 'shipping_tiers').single()
      shipTiersVal = normalizeShippingTiers(shipRow?.value)
      freeAtVal = freeShipThreshold(shipRow?.value)
    } catch { /* 설정 없으면 기본값 */ }
    const shipCalc = computeShipFeeFromItems((data as any)?.items, shipTiersVal, freeAtVal, auto_price)
    const bd = shipCalc.noItems
      ? priceBreakdown(auto_price)
      : priceBreakdown(auto_price, shipCalc.shipUnknown ? 0 : (shipCalc.shipFee ?? 0))
    const shipCellText = shipCalc.noItems ? krw(bd.shipping)
      : shipCalc.shipUnknown ? '담당자 확정'
      : shipCalc.freeShip ? '무료' : krw(bd.shipping)

    const customerEmailPromise = resend.emails.send({
      from: fromEmail,
      to: email,
      subject: `[${quote_no}] 3D 프린팅 견적 요청이 접수되었습니다`,
      html: `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:32px 24px;background:#fff;border-radius:12px;border:1px solid #e5e7eb;">
          <div style="margin-bottom:24px;">
            <h2 style="font-size:20px;margin:0 0 6px;color:#1a1a1a;">견적 요청 접수 확인</h2>
            <p style="color:#6b7280;margin:0;font-size:14px;">안녕하세요 <b>${esc(name)}</b>님, 견적 요청이 정상적으로 접수되었습니다.</p>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;width:120px;">견적 번호</td><td style="padding:10px 0;font-weight:700;color:#2563eb;">${quote_no}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">출력 방식</td><td style="padding:10px 0;">${esc(method)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">소재</td><td style="padding:10px 0;">${esc(material)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">색상</td><td style="padding:10px 0;">${esc(color)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">수량</td><td style="padding:10px 0;">${qty}개</td></tr>
            ${file_name ? `<tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">파일명</td><td style="padding:10px 0;">${esc(file_name)}</td></tr>` : ''}
            ${auto_price ? `
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:9px 0;color:#6b7280;">출력비(공급가)</td><td style="padding:9px 0;text-align:right;">${krw(bd.supply)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:9px 0;color:#6b7280;">부가세(10%)</td><td style="padding:9px 0;text-align:right;">${krw(bd.vat)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:9px 0;color:#6b7280;">배송비</td><td style="padding:9px 0;text-align:right;">${shipCellText}</td></tr>
            <tr><td style="padding:11px 0;color:#1a1a1a;font-weight:700;">합계 (VAT·배송비 포함)</td><td style="padding:11px 0;text-align:right;font-weight:800;font-size:16px;color:#15803d;">${shipCalc.shipUnknown ? krw(bd.total) + ' + 배송비(담당자 확정)' : krw(bd.total)}</td></tr>
            ` : ''}
          </table>
          ${auto_price ? `<p style="color:#9ca3af;font-size:12px;margin:-8px 0 20px;">※ 예상 금액입니다. 담당자 검토 후 확정 금액을 다시 안내드립니다.</p>` : ''}
          ${note ? `<div style="background:#f9fafb;border-radius:8px;padding:12px 16px;margin-bottom:20px;font-size:13px;color:#374151;"><b>요청 사항:</b> ${esc(note)}</div>` : ''}
          ${data.tracking_code ? `
          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:16px;margin-bottom:20px;">
            <div style="font-weight:700;color:#1e3a8a;margin-bottom:6px;">진행상황 확인 안내</div>
            <p style="margin:0 0 10px;font-size:13px;color:#1e40af;">아래 고객 확인 번호로 작업 진행상황을 확인하실 수 있습니다. 진행상황 페이지의 입력창에 확인 번호를 입력하시면 현재 단계를 보실 수 있습니다.</p>
            <div style="font-size:12px;color:#6b7280;">고객 확인 번호</div>
            <div style="font-size:22px;font-weight:800;letter-spacing:2px;color:#1d4ed8;margin:2px 0 12px;">${esc(data.tracking_code)}</div>
            <a href="${siteUrl}/track?code=${encodeURIComponent(data.tracking_code)}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:600;">진행상황 확인하기</a>
            <p style="margin:10px 0 0;font-size:11px;color:#94a3b8;">버튼이 열리지 않으면 다음 주소에서 확인 번호를 입력하세요: ${siteUrl}/track</p>
          </div>` : ''}
          <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:12px 16px;font-size:13px;color:#92400e;">
            담당자 검토 후 <b>1~2 영업일 이내</b> 최종 확정 견적을 이메일로 안내드립니다.
          </div>
        </div>
      `,
    })

    // ── 관리자 알림 이메일 ──────────────────────────────
    const adminEmailPromise = resend.emails.send({
      from: fromEmail,
      to: adminEmail,
      subject: `[새 견적 ${quote_no}] ${name} — ${method} ${qty}개`,
      html: `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:32px 24px;background:#fff;border-radius:12px;border:1px solid #e5e7eb;">
          <h2 style="font-size:18px;margin:0 0 20px;color:#1a1a1a;">새 견적 요청이 접수되었습니다</h2>
          <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;width:120px;">견적 번호</td><td style="padding:10px 0;font-weight:700;color:#2563eb;">${quote_no}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">고객명</td><td style="padding:10px 0;font-weight:600;">${esc(name)} (${esc(company) || '개인'})</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">연락처</td><td style="padding:10px 0;">${esc(email)}${phone ? ' / ' + esc(phone) : ''}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">방식 / 소재</td><td style="padding:10px 0;">${esc(method)} / ${esc(material)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">색상 / 품질</td><td style="padding:10px 0;">${esc(color)} / ${esc(quality)}</td></tr>
            <tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">수량</td><td style="padding:10px 0;">${qty}개</td></tr>
            ${vol > 0 ? `<tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">추정 부피</td><td style="padding:10px 0;">~${vol} cm³</td></tr>` : ''}
            ${auto_price ? `<tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">자동 견적가</td><td style="padding:10px 0;font-weight:700;color:#15803d;">₩${auto_price.toLocaleString('ko-KR')}</td></tr>` : ''}
            ${file_name ? `<tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:10px 0;color:#6b7280;">업로드 파일</td><td style="padding:10px 0;">${esc(file_name)}</td></tr>` : ''}
            ${note ? `<tr><td style="padding:10px 0;color:#6b7280;">요청 사항</td><td style="padding:10px 0;">${esc(note)}</td></tr>` : ''}
          </table>
          <a href="${siteUrl}/admin" style="display:inline-block;padding:12px 24px;background:#2563eb;color:#fff;border-radius:8px;font-size:14px;font-weight:600;text-decoration:none;">
            관리자 페이지에서 확인하기
          </a>
        </div>
      `,
    })
    // 고객·관리자 이메일을 동시에 발송(순차 → 병렬로 대기 시간 단축). 하나가 실패해도 접수는 정상 처리.
    const [custRes, admRes] = await Promise.allSettled([customerEmailPromise, adminEmailPromise])
    if (custRes.status === 'rejected' || (custRes.value as any)?.error) console.error('[EMAIL] 고객 발송 실패')
    else console.log('[EMAIL] 고객 발송 성공:', (custRes.value as any)?.data?.id)
    if (admRes.status === 'rejected' || (admRes.value as any)?.error) console.error('[EMAIL] 관리자 발송 실패')
    else console.log('[EMAIL] 관리자 발송 성공:', (admRes.value as any)?.data?.id)

    return NextResponse.json({ ok: true, quote_no, storage_path, storage_paths: storagePaths, tracking_code: data.tracking_code || null })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 })
  }
}

// ── GET: 견적 목록 조회 (관리자용) ─────────────────────
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })
  const supabaseAdmin = getSupabaseAdmin()
  const { data, error } = await supabaseAdmin
    .from('quotes')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}
