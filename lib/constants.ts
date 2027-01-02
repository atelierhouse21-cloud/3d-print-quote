export const METHODS: Record<string, { label: string; sub: string; price: number; minD: number; maxD: number }> = {
  FDM: { label: 'FDM',       sub: '일반 필라멘트',  price: 2500, minD: 1, maxD: 3 },
  SLA: { label: 'SLA / DLP', sub: '광경화 레진',    price: 4500, minD: 2, maxD: 5 },
  SLS: { label: 'SLS',       sub: '나일론 파우더',  price: 7000, minD: 3, maxD: 7 },
  MJF: { label: 'MJF',       sub: 'HP 멀티젯 퓨전', price: 9500, minD: 3, maxD: 7 },
}

export const MATS: Record<string, string[]> = {
  FDM: ['PLA', 'PETG', 'ABS', 'TPU', 'ASA', 'PLA+'],
  SLA: ['Standard Resin', 'ABS-Like Resin', 'Flexible Resin', 'Castable Resin'],
  SLS: ['PA12 (Nylon)', 'PA11', 'TPU'],
  MJF: ['PA12 (Nylon)', 'PA12GB', 'TPU'],
}

export const COLS: Record<string, string[]> = {
  FDM: ['White', 'Black', 'Gray', 'Red', 'Blue', 'Green', 'Yellow', 'Orange', 'Custom'],
  SLA: ['Clear', 'White', 'Black', 'Gray', 'Custom Pigment'],
  SLS: ['Natural (White)', 'Black', 'Custom Dye'],
  MJF: ['Natural Gray', 'Black'],
}

export const QUAL: Record<string, { v: string; m: number }[]> = {
  FDM: [{ v: 'Draft (0.3mm)', m: 0.7 }, { v: 'Standard (0.2mm layer, 15% infill)', m: 1.0 }, { v: 'Fine (0.1mm)', m: 1.5 }, { v: 'Ultra (0.05mm layer, 45% infill)', m: 2.2 }],
  SLA: [{ v: 'Standard (0.1mm)', m: 1.0 }, { v: 'Fine (0.05mm)', m: 1.8 }],
  SLS: [{ v: 'Standard (0.1mm)', m: 1.0 }],
  MJF: [{ v: 'Standard (0.08mm)', m: 1.0 }, { v: 'Fine (0.04mm)', m: 1.5 }],
}

export function calcPrice(method: string, vol: number, qm: number, qty: number, infill: number): number {
  const base = METHODS[method].price * vol * qm
  const fill = method === 'FDM' ? 0.55 + (infill / 100) * 0.45 : 1
  const disc = qty >= 10 ? 0.85 : qty >= 5 ? 0.92 : 1
  return Math.round((base * fill * disc * qty) / 1000) * 1000
}

export function calcDays(method: string, qty: number): string {
  const m = METHODS[method]
  const x = qty > 5 ? 2 : qty > 2 ? 1 : 0
  return `${m.minD + x} ~ ${m.maxD + x}일`
}

export function krw(n: number | null | undefined): string {
  if (!n) return '-'
  return '₩' + Math.round(n).toLocaleString('ko-KR')
}

export type Quote = {
  id: string
  quote_no: string
  name: string
  email: string
  company?: string
  phone?: string
  address?: string
  file_name?: string
  file_path?: string
  items?: any[]
  vol_cm3?: number
  size_x?: number
  size_y?: number
  size_z?: number
  method: string
  material: string
  color: string
  quality: string
  qty: number
  infill?: number
  note?: string
  auto_price?: number
  admin_price?: number
  admin_days?: string
  admin_note?: string
  final_price?: number
  final_days?: string
  tracking_number?: string
  shipping_company?: string
  issue_note?: string
  admin_comments?: { at: string; text: string }[]
  privacy_consent?: boolean
  marketing_consent?: boolean
  stage_times?: Record<string, string>
  deleted_at?: string | null
  as_origin?: {
    quote_no?: string; shipping_company?: string; tracking_number?: string
    final_price?: number; final_days?: string; shipped_at?: string
  } | null
  status: 'pending' | 'approved' | 'rejected' | 'payment_confirmed' | 'printing' | 'post_processing' | 'shipping_ready' | 'shipped' | 'issue_reported'
  created_at: string
}

// ═══════════════════════════════════════════════════════════════
// v2 옵션 모델 (소재별 밀도·색상 / 품질별 보정값 / 방식별 단가계수)
// ═══════════════════════════════════════════════════════════════
export type MaterialCfg = { name: string; density: number; coefficient: number; minPrice: number; maxX: number; maxY: number; maxZ: number; colors: string[] }
export type QualityCfg  = { name: string; factor: number; infill: number }  // infill: 채움율(%) — FDM은 새 수식의 α, 기타 방식은 재료비율(%)
export type MethodCfg   = { enabled: boolean; dailyLimit: number; capacityLimit: number; shellThickness: number; lossFactor: number; materials: MaterialCfg[]; qualities: QualityCfg[] }  // dailyLimit: 혼잡 안내 기준(진행 중 작업 수), capacityLimit: 접수 마감 기준(진행 중 작업 수), shellThickness/lossFactor: FDM 전용
export type PrintOptions = Record<string, MethodCfg>

// 소재별 기본 단가 계수 (관리자 설정 값) — 관리자가 조정 가능
export const DEFAULT_COEFF: Record<string, number> = { FDM: 2000, SLA: 3600, SLS: 5600, MJF: 7600 }

// 소재별 기본 밀도(g/cm³ 근사) — 목록에 없으면 1.0
export const DEFAULT_DENSITY: Record<string, number> = {
  'PLA': 1.24, 'PLA+': 1.25, 'PETG': 1.27, 'ABS': 1.04, 'TPU': 1.21, 'ASA': 1.07,
  'Standard Resin': 1.15, 'ABS-Like Resin': 1.15, 'Flexible Resin': 1.10, 'Castable Resin': 1.10,
  'PA12 (Nylon)': 1.01, 'PA11': 1.03, 'PA12GB': 1.30,
}

// 국내 택배사 목록
export const COURIERS: string[] = [
  'CJ대한통운', '우체국택배', '한진택배', '롯데택배', '로젠택배',
  '경동택배', '대신택배', '일양로지스', 'GS Postbox 택배', 'CU 편의점택배',
  '쿠팡 로지스틱스', '직접 수령',
]

// 방식 1개의 기본 설정 생성
export function defaultMethodCfg(method: string): MethodCfg {
  const coeff = DEFAULT_COEFF[method] ?? 1000
  const materials: MaterialCfg[] = (MATS[method] || []).map(name => ({
    name, density: DEFAULT_DENSITY[name] ?? 1.0, coefficient: coeff, minPrice: 0, maxX: 0, maxY: 0, maxZ: 0, colors: [...(COLS[method] || [])],
  }))
  const qualities: QualityCfg[] = (QUAL[method] || []).map(q => ({ name: q.v, factor: q.m, infill: 100 }))
  return { enabled: true, dailyLimit: 0, capacityLimit: 0, shellThickness: 1.1, lossFactor: 1.04, materials, qualities }
}

// 전체 기본 설정
export function defaultSettings(): PrintOptions {
  const r: PrintOptions = {}
  for (const m of Object.keys(METHODS)) r[m] = defaultMethodCfg(m)
  return r
}

// 저장된 설정(구·신버전)을 신버전 형태로 정규화
export function normalizeSettings(data: any): PrintOptions {
  const ALL = Object.keys(METHODS)
  if (!data || typeof data !== 'object' || Object.keys(data).length === 0) return defaultSettings()

  // 예전에 저장된 품질 라벨을 최신 라벨로 자동 치환(DB 재저장 없이도 반영)
  const QUALITY_RENAME: Record<string, string> = {
    'Standard (0.2mm)': 'Standard (0.2mm layer, 15% infill)',
    'Ultra (0.05mm)':   'Ultra (0.05mm layer, 45% infill)',
  }
  const renameQ = (n: string) => QUALITY_RENAME[n] || n

  // 아주 구버전: { methods:[], qualities:[] }
  if (Array.isArray(data.methods) || Array.isArray(data.qualities)) {
    const enabled: string[] = data.methods || ALL
    const r: PrintOptions = {}
    for (const m of ALL) { const d = defaultMethodCfg(m); d.enabled = enabled.includes(m); r[m] = d }
    return r
  }

  const r: PrintOptions = {}
  for (const m of ALL) {
    const cur = data[m]
    if (!cur || typeof cur !== 'object') { r[m] = defaultMethodCfg(m); continue }

    const matsAreObjects  = Array.isArray(cur.materials) && cur.materials.length > 0 && typeof cur.materials[0] === 'object'
    const qualsAreObjects = Array.isArray(cur.qualities) && cur.qualities.length > 0 && typeof cur.qualities[0] === 'object'

    if (matsAreObjects && qualsAreObjects) {
      // 이미 신버전
      const methodCoeff = typeof cur.coefficient === 'number' ? cur.coefficient : (DEFAULT_COEFF[m] ?? 1000)
      r[m] = {
        enabled: cur.enabled !== false,
        dailyLimit: Number(cur.dailyLimit) || 0,
        capacityLimit: Number(cur.capacityLimit) || 0,
        shellThickness: Number(cur.shellThickness) > 0 ? Number(cur.shellThickness) : 1.1,
        lossFactor: Number(cur.lossFactor) > 0 ? Number(cur.lossFactor) : 1.04,
        materials: cur.materials.map((x: any) => ({
          name: String(x.name),
          density: Number(x.density) || 1.0,
          coefficient: Number(x.coefficient) || methodCoeff,
          minPrice: Number(x.minPrice) || 0,
          maxX: Number(x.maxX) || 0,
          maxY: Number(x.maxY) || 0,
          maxZ: Number(x.maxZ) || 0,
          colors: Array.isArray(x.colors) ? x.colors.map(String) : [],
        })),
        qualities: cur.qualities.map((x: any) => ({ name: renameQ(String(x.name)), factor: Number(x.factor) || 1.0, infill: (x.infill != null ? Number(x.infill) : (x.weightRatio != null ? Number(x.weightRatio) * 100 : 100)) })),
      }
    } else {
      // 구버전(colors[], materials[], qualities[]) → 신버전 변환
      const methodCoeff = typeof cur.coefficient === 'number' ? cur.coefficient : (DEFAULT_COEFF[m] ?? 1000)
      const oldColors: string[] = Array.isArray(cur.colors) ? cur.colors : (COLS[m] || [])
      const oldMats: string[]   = Array.isArray(cur.materials) ? cur.materials : (MATS[m] || [])
      const oldQuals: string[]  = Array.isArray(cur.qualities) ? cur.qualities : (QUAL[m] || []).map(q => q.v)
      r[m] = {
        enabled: cur.enabled !== false,
        dailyLimit: Number(cur.dailyLimit) || 0,
        capacityLimit: Number(cur.capacityLimit) || 0,
        shellThickness: Number(cur.shellThickness) > 0 ? Number(cur.shellThickness) : 1.1,
        lossFactor: Number(cur.lossFactor) > 0 ? Number(cur.lossFactor) : 1.04,
        materials: oldMats.map(name => ({ name, density: DEFAULT_DENSITY[name] ?? 1.0, coefficient: methodCoeff, minPrice: 0, maxX: 0, maxY: 0, maxZ: 0, colors: [...oldColors] })),
        qualities: oldQuals.map(name => {
          const f = (QUAL[m] || []).find(q => q.v === name)
          return { name: renameQ(name), factor: f ? f.m : 1.0, infill: 100 }
        }),
      }
    }
  }
  return r
}

// v2 가격식: 부피 × 밀도 × 단가계수 × 수량 × 품질보정값 (100원 단위 반올림)
export function calcPriceV2(vol: number, density: number, coefficient: number, qty: number, qualityFactor: number, weightRatio: number = 1): number {
  const wr = (typeof weightRatio === 'number' && weightRatio > 0) ? weightRatio : 1
  const p = vol * density * coefficient * qty * qualityFactor * wr
  if (!isFinite(p) || p <= 0) return 0
  return Math.round(p / 100) * 100
}

// FDM 정밀 견적: 외피(100%)와 내부(채움율 α)를 분리해 재료 소모량을 추정.
//   M = ρ × (Vshell + Vinfill×α) × qty × Kloss,  금액 = M × 단가계수(원/g) × 품질보정
//   Vshell ≈ 표면적(cm²) × 실효외피두께(cm),  Vinfill = max(V − Vshell, 0)
// vol: cm³, surfaceCm2: cm², shellThicknessMm: mm, infillPercent: 0~100
export function calcPriceFDM(
  vol: number, surfaceCm2: number, density: number, coefficient: number,
  qty: number, qualityFactor: number, infillPercent: number,
  shellThicknessMm: number, lossFactor: number
): number {
  const V = Math.max(Number(vol) || 0, 0)
  const S = Math.max(Number(surfaceCm2) || 0, 0)
  const alpha = Math.min(Math.max(Number(infillPercent) || 0, 0), 100) / 100
  const tCm = Math.max(Number(shellThicknessMm) || 0, 0) / 10   // mm → cm
  const kLoss = Number(lossFactor) > 0 ? Number(lossFactor) : 1
  let vShell = S * tCm
  if (vShell > V) vShell = V                    // 하한: 외피가 전체 부피를 넘을 수 없음
  const vInfill = Math.max(V - vShell, 0)
  const mass = (Number(density) || 0) * (vShell + vInfill * alpha) * (Number(qty) || 1) * kLoss
  const p = mass * (Number(coefficient) || 0) * (Number(qualityFactor) || 1)
  if (!isFinite(p) || p <= 0) return 0
  return Math.round(p / 100) * 100
}

// 개인정보 보유기간(년) — 견적 요청일 기준. 이 기간이 지나면 관리자 페이지에서 자동 삭제됨.
export const RETENTION_MONTHS = 6
export const RETENTION_MS = RETENTION_MONTHS * 30 * 24 * 60 * 60 * 1000

// 부가세율 / 기본 배송비
export const VAT_RATE = 0.1
export const SHIPPING_FEE = 4500

// 무게 구간별 배송비 (maxKg=0 → 상한 없음, 초과 구간). 국내 택배 3사 평균 기준 기본값.
export type ShippingTier = { maxKg: number; fee: number }
export const DEFAULT_SHIPPING_TIERS: ShippingTier[] = [
  { maxKg: 2,  fee: 5000 },
  { maxKg: 5,  fee: 5800 },
  { maxKg: 10, fee: 7200 },
  { maxKg: 20, fee: 8800 },
  { maxKg: 0,  fee: 11700 },
]

// 무게(kg)에 해당하는 배송비 구간 금액
export function shippingForWeight(weightKg: number, tiers?: ShippingTier[]): number {
  const list = (tiers && tiers.length) ? tiers : DEFAULT_SHIPPING_TIERS
  const w = Number(weightKg) || 0
  const capped = list.filter(t => Number(t.maxKg) > 0).sort((a, b) => a.maxKg - b.maxKg)
  for (const t of capped) if (w <= Number(t.maxKg)) return Math.round(Number(t.fee) || 0)
  const over = list.find(t => Number(t.maxKg) === 0)
  if (over) return Math.round(Number(over.fee) || 0)
  return capped.length ? Math.round(Number(capped[capped.length - 1].fee) || 0) : 0
}

export function normalizeShippingTiers(raw: any): ShippingTier[] {
  const arr = Array.isArray(raw?.tiers) ? raw.tiers : (Array.isArray(raw) ? raw : null)
  if (!arr || !arr.length) return [...DEFAULT_SHIPPING_TIERS]
  return arr.map((t: any) => ({ maxKg: Number(t.maxKg) || 0, fee: Math.round(Number(t.fee) || 0) }))
}

// 무료배송 기준(공급가 VAT·배송비 제외 기준). 이 금액 이상이면 배송비 0.
export const DEFAULT_FREE_SHIP_THRESHOLD = 50000
export function freeShipThreshold(raw: any): number {
  const v = Number(raw?.freeThreshold)
  return (isFinite(v) && v >= 0) ? Math.round(v) : DEFAULT_FREE_SHIP_THRESHOLD
}

// 공급가(VAT 별도)로부터 부가세·배송비·합계 계산.
// shipping을 넘기면 그 값을 배송비로 사용(무게 구간 결과). 생략하면 기존 고정 배송비.
export function priceBreakdown(supply: number | null | undefined, shipping?: number) {
  const s = Math.round(Number(supply) || 0)
  const vat = Math.round(s * VAT_RATE)
  const ship = shipping === undefined ? (s > 0 ? SHIPPING_FEE : 0) : Math.round(Number(shipping) || 0)
  return { supply: s, vat, shipping: ship, total: s + vat + ship }
}

// 견적서 항목(items)의 추정 무게 합으로 배송비를 계산(고객/관리자/이메일 공용).
// 무게 미상(담당자 견적·부피 없음 등)이 하나라도 있으면 shipFee=null(담당자 확정).
// 항목 배열이 없으면 noItems=true(레거시 견적 → 호출부가 기존 고정 배송비로 대체).
export function computeShipFeeFromItems(
  items: any[] | null | undefined,
  tiers: ShippingTier[] | undefined,
  freeThreshold: number,
  supply: number | null | undefined,
): { shipUnknown: boolean; totalWeightKg: number; freeShip: boolean; shipFee: number | null; noItems: boolean } {
  const list = Array.isArray(items) ? items : []
  if (list.length === 0) return { shipUnknown: false, totalWeightKg: 0, freeShip: false, shipFee: null, noItems: true }
  const isManual = (it: any) => it?.manualReview === true || !it?.calc || !(Number(it?.vol) > 0)
  const shipUnknown = list.some(isManual)
  const totalWeightKg = list.reduce((s: number, it: any) => s + (isManual(it) ? 0 : (Number(it?.calc?.mass) || 0)), 0) / 1000
  const sup = Number(supply) || 0
  const freeShip = !shipUnknown && freeThreshold > 0 && sup >= freeThreshold
  const shipFee = shipUnknown ? null : (freeShip ? 0 : shippingForWeight(totalWeightKg, tiers))
  return { shipUnknown, totalWeightKg, freeShip, shipFee, noItems: false }
}

// 진행 중(배송준비 단계 미만)으로 간주하는 상태 — 혼잡/마감 판정의 기준
export const ACTIVE_STATUSES = ['pending', 'approved', 'payment_confirmed', 'printing', 'post_processing']

// ═══════════════════════════════════════════════════════════════
// 메시 이상(구멍·뒤집힌 면) 감지 오차 설정 — 관리자 설정에서 조정 가능
// ═══════════════════════════════════════════════════════════════
// vertexMergeMm: 두 정점 좌표 차이가 이 값(mm) 이내면 "같은 점"으로 취급해 변을 짝짓는다.
//   값을 낮추면(엄격) 익스포터의 미세한 부동소수점 오차만으로도 정상 파일이 오탐될 수 있고,
//   값을 높이면(관대) 실제로 서로 다른 두 점(정밀하게 가까이 붙은 형상)이 하나로 합쳐져
//   오히려 새로운 오탐이 생기거나 실제 결함을 놓칠 수 있다. 파일 특성에 따라 최적값이 달라서
//   관리자가 직접 조정할 수 있게 함.
// anomalyThreshold: 병합 오차로 인해 생기는 미세한 스냅 경계 오차(이상 변 1~2개 수준)는 무시하고,
//   이 값을 "초과"하는 이상 변이 감지될 때만 메시 이상으로 판정한다.
// junkEnabled: 미세 부스러기(본체와 분리된 작은 조각) 감지 on/off.
// junkTriPct: 전체 삼각형 수 대비 이 %'미만'이고  (예: 1 → 1% 미만)
// junkSizePct: 가장 큰 덩어리 크기 대비 이 %'미만'인 덩어리를  (예: 5 → 5% 미만)
//   "미세 부스러기"로 판정한다. 두 조건을 모두 만족해야 함. 값을 키우면 더 큰 조각까지 부스러기로 본다.
// overlapEnabled: 서피스 겹침(자기교차) 감지 on/off.
// gapEnabled: 좁은 간격(서피스 간 간섭) 감지 on/off.
// gapMinMm: 마주 보는 두 면 사이 거리가 이 값(mm) 미만이면 "출력이 붙어버릴 수 있는 좁은 간격"으로 본다.
export type MeshCheckCfg = {
  vertexMergeMm: number; anomalyThreshold: number;
  junkEnabled: boolean; junkTriPct: number; junkSizePct: number;
  overlapEnabled: boolean; gapEnabled: boolean; gapMinMm: number;
}
export const DEFAULT_MESH_CHECK: MeshCheckCfg = {
  vertexMergeMm: 0.01, anomalyThreshold: 2,
  junkEnabled: true, junkTriPct: 1, junkSizePct: 5,
  overlapEnabled: true, gapEnabled: true, gapMinMm: 0.8,
}
export function normalizeMeshCheck(raw: any): MeshCheckCfg {
  const v = Number(raw?.vertexMergeMm)
  const t = Number(raw?.anomalyThreshold)
  const jt = Number(raw?.junkTriPct)
  const js = Number(raw?.junkSizePct)
  const gm = Number(raw?.gapMinMm)
  return {
    vertexMergeMm: (isFinite(v) && v > 0) ? v : DEFAULT_MESH_CHECK.vertexMergeMm,
    anomalyThreshold: (isFinite(t) && t >= 0) ? Math.round(t) : DEFAULT_MESH_CHECK.anomalyThreshold,
    junkEnabled: raw?.junkEnabled === undefined ? DEFAULT_MESH_CHECK.junkEnabled : raw.junkEnabled !== false,
    junkTriPct: (isFinite(jt) && jt > 0) ? jt : DEFAULT_MESH_CHECK.junkTriPct,
    junkSizePct: (isFinite(js) && js > 0) ? js : DEFAULT_MESH_CHECK.junkSizePct,
    overlapEnabled: raw?.overlapEnabled === undefined ? DEFAULT_MESH_CHECK.overlapEnabled : raw.overlapEnabled !== false,
    gapEnabled: raw?.gapEnabled === undefined ? DEFAULT_MESH_CHECK.gapEnabled : raw.gapEnabled !== false,
    gapMinMm: (isFinite(gm) && gm > 0) ? gm : DEFAULT_MESH_CHECK.gapMinMm,
  }
}
