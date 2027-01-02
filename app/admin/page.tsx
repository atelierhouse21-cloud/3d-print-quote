'use client'
import { useState, useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { parseStlToTriangleSoup } from '@/lib/stl'
import { METHODS, krw, calcDays, COURIERS, normalizeSettings, defaultMethodCfg, DEFAULT_DENSITY, DEFAULT_COEFF, RETENTION_MS , priceBreakdown, normalizeShippingTiers, DEFAULT_SHIPPING_TIERS, freeShipThreshold, DEFAULT_MESH_CHECK, normalizeMeshCheck, computeShipFeeFromItems} from '@/lib/constants'
import type { Quote, PrintOptions, MethodCfg, MaterialCfg, QualityCfg, ShippingTier, MeshCheckCfg } from '@/lib/constants'
import { parseStepToTriangleSoup } from '@/lib/occt'

// 관리자 전용: 접수된 파일의 견적 계산 근거(중간값) 표시 토글
function CalcDetail({ fl }: { fl: any }) {
  const [open, setOpen] = useState(false)
  const calc = fl?.calc
  const num = (n: any) => (Number(n) || 0).toLocaleString()
  const won = (n: any) => (Math.round(Number(n) || 0)).toLocaleString() + '원'
  const rows: [string, string][] = []
  let formula = ''
  if (calc) {
    if (calc.method === 'FDM') {
      rows.push(['방식', 'FDM (정밀 수식)'])
      rows.push(['표면적', `${num(calc.surfaceArea)} cm²`])
      rows.push(['전체 부피', `${num(calc.volume)} cm³`])
      rows.push(['채움율(α)', `${num(calc.infill)} %`])
      rows.push(['실효 외피두께', `${num(calc.shellThickness)} mm`])
      rows.push(['외피 부피', `${num(calc.vShell)} cm³`])
      rows.push(['내부 부피', `${num(calc.vInfill)} cm³`])
      rows.push(['밀도', `${num(calc.density)} g/cm³`])
      rows.push(['손실 보정계수', `× ${num(calc.lossFactor)}`])
      rows.push(['수량', `${num(calc.qty)} 개`])
      rows.push(['추정 무게', `${num(calc.mass)} g`])
      rows.push(['단가계수', `${num(calc.coefficient)} 원/g`])
      rows.push(['품질 보정값', `× ${num(calc.factor)}`])
      formula = '밀도 × (외피부피 + 내부부피 × 채움율) × 수량 × 손실계수 × 단가계수 × 품질보정값'
    } else {
      rows.push(['방식', String(calc.method || '-')])
      rows.push(['전체 부피', `${num(calc.volume)} cm³`])
      rows.push(['밀도', `${num(calc.density)} g/cm³`])
      rows.push(['추정 무게', `${num(calc.mass)} g`])
      rows.push(['재료비율', `${num(calc.materialRatio)} %`])
      rows.push(['수량', `${num(calc.qty)} 개`])
      rows.push(['단가계수', `${num(calc.coefficient)} 원/g`])
      rows.push(['품질 보정값', `× ${num(calc.factor)}`])
      formula = '부피 × 밀도 × 단가계수 × 수량 × 품질보정값 × 재료비율'
    }
    if (calc.minPrice) rows.push(['최소금액(하한)', won(calc.minPrice)])
  } else {
    // 근거 미저장(업데이트 이전 접수 건) — 저장된 기본값만 표시
    rows.push(['방식', METHODS[fl.method]?.label || fl.method || '-'])
    if (fl.vol) rows.push(['전체 부피', `${num(fl.vol)} cm³`])
    if (fl.surfaceArea) rows.push(['표면적', `${num(fl.surfaceArea)} cm²`])
    rows.push(['수량', `${num(fl.qty)} 개`])
  }
  return (
    <div style={{ marginTop:8 }}>
      <button onClick={()=>setOpen(o=>!o)}
        style={{ padding:'6px 12px', background:'#fff', color:'#6d28d9', border:'1px solid #ddd6fe', borderRadius:8, fontSize:12, fontWeight:600, cursor:'pointer' }}>
        {open ? '계산 상세 닫기' : '계산 상세'}
      </button>
      {open && (
        <div style={{ marginTop:8, padding:'12px 14px', background:'#faf5ff', border:'1px solid #e9d5ff', borderRadius:8 }}>
          {!calc && (
            <div style={{ fontSize:11, color:'#b45309', background:'#fffbeb', border:'1px solid #fde68a', borderRadius:6, padding:'7px 10px', marginBottom:10 }}>
              이 건은 계산 근거 저장 기능 적용 이전에 접수되어, 상세 계산 과정은 표시되지 않습니다. (이후 접수 건부터 전체 표시)
            </div>
          )}
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px 14px' }}>
            {rows.map(([l,v]) => (
              <div key={l} style={{ display:'flex', justifyContent:'space-between', fontSize:12, borderBottom:'1px solid #f3e8ff', paddingBottom:3 }}>
                <span style={{ color:'#6b7280' }}>{l}</span><span style={{ fontWeight:600 }}>{v}</span>
              </div>
            ))}
          </div>
          {formula && (
            <div style={{ marginTop:10, paddingTop:10, borderTop:'1px solid #e9d5ff', fontSize:11, color:'#6d28d9', lineHeight:1.6 }}>
              {formula}
            </div>
          )}
          {calc && (() => {
            const n = (x: any) => (Number(x) || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })
            const lines: string[] = []
            if (calc.method === 'FDM') {
              const alpha = (Number(calc.infill) || 0) / 100
              const infillPart = (Number(calc.vInfill) || 0) * alpha
              const effVol = (Number(calc.vShell) || 0) + infillPart
              lines.push(`① 내부 기여부피 = 내부부피 ${n(calc.vInfill)} × 채움율 ${n(calc.infill)}% = ${n(infillPart)} cm³`)
              lines.push(`② 유효 부피 = 외피 ${n(calc.vShell)} + ${n(infillPart)} = ${n(effVol)} cm³`)
              lines.push(`③ 추정 무게 = ${n(effVol)} × 밀도 ${n(calc.density)} × 수량 ${n(calc.qty)} × 손실 ${n(calc.lossFactor)} = ${n(calc.mass)} g`)
              lines.push(`④ 금액 = 무게 ${n(calc.mass)} × 단가 ${n(calc.coefficient)}원/g × 품질보정 ${n(calc.factor)} = ${n((Number(calc.mass)||0)*(Number(calc.coefficient)||0)*(Number(calc.factor)||0))} 원`)
            } else {
              const mass = (Number(calc.volume)||0)*(Number(calc.density)||0)*(Number(calc.qty)||0)
              const ratio = (Number(calc.materialRatio) || 100) / 100
              lines.push(`① 추정 무게 = 부피 ${n(calc.volume)} × 밀도 ${n(calc.density)} × 수량 ${n(calc.qty)} = ${n(mass)} g`)
              lines.push(`② 금액 = 무게 ${n(mass)} × 단가 ${n(calc.coefficient)}원/g × 품질보정 ${n(calc.factor)} × 재료비율 ${n(calc.materialRatio)}% = ${n(mass*(Number(calc.coefficient)||0)*(Number(calc.factor)||0)*ratio)} 원`)
            }
            lines.push(`⑤ 100원 단위 반올림${calc.minPrice ? ` 후 최소금액 ${won(calc.minPrice)}과 비교(큰 값 적용)` : ''} → ${won(calc.price)}`)
            return (
              <div style={{ marginTop:10, padding:'10px 12px', background:'#fff', border:'1px solid #e9d5ff', borderRadius:6 }}>
                <div style={{ fontSize:11, fontWeight:700, color:'#6d28d9', marginBottom:6 }}>계산 과정 (값 대입)</div>
                {lines.map((ln, i) => (
                  <div key={i} style={{ fontSize:11.5, color:'#374151', lineHeight:1.7, wordBreak:'keep-all' }}>{ln}</div>
                ))}
              </div>
            )
          })()}
          <div style={{ marginTop:8, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            <span style={{ fontSize:12, color:'#6b7280' }}>산출 예상가 (100원 단위 반올림)</span>
            <span style={{ fontSize:15, fontWeight:800, color:'#6d28d9' }}>{calc ? won(calc.price) : (fl.price!=null ? won(fl.price) : (fl.manualReview ? '담당자 견적' : '-'))}</span>
          </div>
        </div>
      )}
    </div>
  )
}

// 관리자용 3D 미리보기 (버튼 클릭 시 저장된 파일을 불러와 렌더링)
function AdminSTLViewer({ path, password, adminId }: { path: string; password: string; adminId: string }) {
  const [open, setOpen] = useState(false)
  const mountRef = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (!open) return
    let disposed = false
    let renderer: THREE.WebGLRenderer | null = null
    let controls: any = null
    let geometry: THREE.BufferGeometry | null = null
    let material: THREE.Material | null = null
    let ro: ResizeObserver | null = null
    let animId = 0
    setLoading(true); setErr('')

    ;(async () => {
      try {
        const res = await fetch(`/api/admin/download?path=${encodeURIComponent(path)}`, { headers: { 'x-admin-password': password, 'x-admin-id': adminId } })
        const j = await res.json()
        if (!res.ok || !j.url) throw new Error(j.error || '파일을 불러오지 못했습니다')
        const buf = await (await fetch(j.url)).arrayBuffer()
        if (disposed) return
        const ext = path.split('.').pop()?.toLowerCase()
        if (ext === 'stp' || ext === 'step') {
          const verts0 = await parseStepToTriangleSoup(buf)
          if (disposed) return
          geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(verts0, 3))
        } else {
          const verts0 = parseStlToTriangleSoup(buf)
          if (!verts0.length) throw new Error('STL에서 삼각형을 읽지 못했습니다 (파일 형식 확인 필요)')
          geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(verts0, 3))
        }
        const mount = mountRef.current
        if (!mount) { setLoading(false); return }
        const W = mount.clientWidth || 400, H = 240
        geometry.center(); geometry.computeVertexNormals(); geometry.computeBoundingSphere()
        const radius = geometry.boundingSphere?.radius || 1
        const scene = new THREE.Scene(); scene.background = new THREE.Color(0xeef1f5)
        const camera = new THREE.PerspectiveCamera(35, W/H, radius*0.01, radius*100)
        const dist = radius / Math.sin((35*Math.PI/180)/2) * 1.25
        camera.position.set(dist*0.55, dist*0.4, dist*0.95)
        renderer = new THREE.WebGLRenderer({ antialias: true })
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
        renderer.setSize(W, H)
        renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%'; renderer.domElement.style.display = 'block'
        mount.appendChild(renderer.domElement)
        scene.add(new THREE.AmbientLight(0xffffff, 0.45))
        const d1 = new THREE.DirectionalLight(0xffffff, 1.25); d1.position.set(1,1.4,1); scene.add(d1)
        const d2 = new THREE.DirectionalLight(0xffffff, 0.4); d2.position.set(-1,0.4,-0.9); scene.add(d2)
        material = new THREE.MeshStandardMaterial({ color: 0x3a5a92, metalness: 0.2, roughness: 0.5 })
        scene.add(new THREE.Mesh(geometry, material))
        controls = new OrbitControls(camera, renderer.domElement)
        controls.enableDamping = true; controls.dampingFactor = 0.1; controls.target.set(0,0,0); controls.update()
        const animate = () => { if (disposed || !renderer) return; animId = requestAnimationFrame(animate); controls.update(); renderer.render(scene, camera) }
        animate()
        ro = new ResizeObserver(() => { if (!renderer || !mount) return; const w = mount.clientWidth || W; renderer.setSize(w, H); camera.aspect = w/H; camera.updateProjectionMatrix() })
        ro.observe(mount)
        setLoading(false)
      } catch (e: any) { if (!disposed) { setErr(e?.message || '미리보기 실패'); setLoading(false) } }
    })()

    return () => {
      disposed = true
      cancelAnimationFrame(animId)
      ro?.disconnect()
      try { controls?.dispose?.() } catch {}
      try { geometry?.dispose() } catch {}
      try { (material as any)?.dispose?.() } catch {}
      if (renderer) { renderer.dispose(); const dom = renderer.domElement; if (dom && dom.parentNode) dom.parentNode.removeChild(dom) }
    }
  }, [open, path, password])

  return (
    <div style={{ marginTop:8 }}>
      <button onClick={()=>setOpen(o=>!o)}
        style={{ padding:'6px 12px', background:'#fff', color:'#2563eb', border:'1px solid #bfdbfe', borderRadius:8, fontSize:12, fontWeight:600, cursor:'pointer' }}>
        {open ? '미리보기 닫기' : '3D 미리보기'}
      </button>
      {open && (
        <div ref={mountRef} style={{ height:240, background:'#eef1f5', borderRadius:8, marginTop:8, position:'relative', touchAction:'none', overflow:'hidden', border:'1px solid #e5e7eb' }}>
          {loading && <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, color:'#6b7280' }}>불러오는 중...</div>}
          {err && <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, color:'#dc2626' }}>{err}</div>}
        </div>
      )}
    </div>
  )
}

const S: Record<string, React.CSSProperties> = {
  wrap: { maxWidth:900, margin:'0 auto', padding:'24px 16px 60px' },
  card: { background:'#fff', borderRadius:16, border:'1px solid #e5e7eb' },
  body: { padding:24 },
  btn:  { padding:'9px 20px', borderRadius:9, fontSize:14, fontWeight:600, cursor:'pointer', border:'none', display:'inline-flex', alignItems:'center', gap:6 },
  sBtn: { padding:'8px 16px', borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer', background:'#fff', color:'#374151', border:'1.5px solid #d1d5db' },
  inp:  { width:'100%', padding:'10px 12px', border:'1.5px solid #d1d5db', borderRadius:8, fontSize:14, fontFamily:'inherit', outline:'none' },
  lbl:  { fontSize:12, fontWeight:700, color:'#374151', textTransform:'uppercase', letterSpacing:'.4px', display:'block', marginBottom:6 } as React.CSSProperties,
  grp:  { display:'flex', flexDirection:'column', gap:6 },
}

const BADGE: Record<string, React.CSSProperties> = {
  pending:  { background:'#fffbeb', color:'#92400e', border:'1px solid #fcd34d' },
  approved: { background:'#f0fdf4', color:'#14532d', border:'1px solid #86efac' },
  payment_confirmed: { background:'#eff6ff', color:'#1e40af', border:'1px solid #93c5fd' },
  printing: { background:'#f5f3ff', color:'#5b21b6', border:'1px solid #c4b5fd' },
  post_processing: { background:'#fdf4ff', color:'#86198f', border:'1px solid #f0abfc' },
  shipping_ready: { background:'#f0fdfa', color:'#134e4a', border:'1px solid #5eead4' },
  shipped: { background:'#f0fdf4', color:'#14532d', border:'1px solid #86efac' },
  issue_reported: { background:'#fef2f2', color:'#991b1b', border:'1px solid #fca5a5' },
  rejected: { background:'#fef2f2', color:'#7f1d1d', border:'1px solid #fca5a5' },
}

const BADGE_LABEL: Record<string, string> = {
  pending:'검토 중', approved:'승인됨', payment_confirmed:'결제 확인',
  printing:'출력 중', post_processing:'후처리 중', shipping_ready:'배송 준비',
  shipped:'발송 완료', issue_reported:'문제 상황', rejected:'거절됨'
}

const STATUS_LABELS: Record<string, string> = {
  pending:'검토중', approved:'견적 확정', payment_confirmed:'결제 확인',
  printing:'출력 중', post_processing:'후처리 중', shipping_ready:'배송 준비',
  shipped:'발송 완료', issue_reported:'문제 상황 접수', rejected:'거절',
}

// ── 단계별 다음 처리(단순 상태 전환 + 안내 메일) ──
// 견적 확정(approve)·발송(ship)은 별도 폼이 필요하므로 여기 포함하지 않는다.
const NEXT_STEP: Record<string, { next: string; label: string }> = {
  approved:          { next: 'payment_confirmed', label: '결제 확인 처리' },
  payment_confirmed: { next: 'printing',          label: '출력 시작 처리' },
  printing:          { next: 'post_processing',   label: '후처리 시작 처리' },
  post_processing:   { next: 'shipping_ready',    label: '배송 준비 완료 처리' },
}

// ── 설정 정규화는 lib/constants의 공용 normalizeSettings 사용 ──

// ── Supabase 파일 다운로드 ──
async function downloadFile(filePath: string, fileName: string, password: string, adminId: string) {
  try {
    const res = await fetch(`/api/admin/download?path=${encodeURIComponent(filePath)}`, {
      headers: { 'x-admin-password': password, 'x-admin-id': adminId }
    })
    if (!res.ok) throw new Error('다운로드 실패')
    const { url } = await res.json()
    const a = document.createElement('a'); a.href = url; a.download = fileName; a.click()
  } catch (e: any) { alert('다운로드 오류: ' + e.message) }
}

// 처리 시각 포맷: YYMMDD_HH:MM:SS (24시간, 한국시간)
function fmtStageTime(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone:'Asia/Seoul', year:'2-digit', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
  }).formatToParts(d)
  const g = (t: string) => parts.find(p => p.type === t)?.value || ''
  return `${g('year')}${g('month')}${g('day')}_${g('hour')}:${g('minute')}:${g('second')}`
}

// ── 마일스톤 ──
function Milestone({ quote }: { quote: Quote }) {
  const steps = [
    { key:'pending', label:'검토중' }, { key:'approved', label:'견적확정' },
    { key:'payment_confirmed', label:'결제확인' }, { key:'printing', label:'출력중' },
    { key:'post_processing', label:'후처리' }, { key:'shipping_ready', label:'배송준비' },
    { key:'shipped', label:'발송완료' },
  ]
  const currentIdx = steps.findIndex(s => s.key === quote.status)
  const times = quote.stage_times || {}
  // pending(검토중) 시각은 접수 시각(created_at) 사용
  const timeFor = (key: string) => key === 'pending' ? quote.created_at : times[key]
  return (
    <div style={{ display:'flex', alignItems:'flex-start', gap:8, padding:'16px 0', borderBottom:'1px solid #e5e7eb' }}>
      {steps.map((step, idx) => {
        const isPast = idx < currentIdx; const isCurrent = idx === currentIdx
        const t = fmtStageTime(timeFor(step.key))
        return (
          <div key={step.key} style={{ display:'flex', alignItems:'flex-start', flex:1 }}>
            <div style={{ display:'flex', flexDirection:'column', alignItems:'center', flex:1 }}>
              <div style={{ width:32, height:32, borderRadius:'50%',
                background: isCurrent?'#2563eb':isPast?'#10b981':'#e5e7eb',
                color: isCurrent||isPast?'#fff':'#9ca3af',
                display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, fontWeight:700, marginBottom:6 }}>
                {idx+1}
              </div>
              <div style={{ fontSize:11, fontWeight:600, color: isCurrent?'#2563eb':isPast?'#10b981':'#9ca3af' }}>
                {step.label}
              </div>
              <div style={{ fontSize:8.5, color:'#9ca3af', marginTop:3, minHeight:11, textAlign:'center', lineHeight:1.25, letterSpacing:'-.2px' }}>
                {t}
              </div>
            </div>
            {idx < steps.length-1 && (
              <div style={{ flex:0.5, height:2, background: isPast?'#10b981':'#e5e7eb', marginTop:15 }} />
            )}
          </div>
        )
      })}
    </div>
  )
}

// ── 방식별 설정 카드 (v2: 단가계수 / 소재별 밀도·색상 / 품질별 보정값) ──
function MethodSettingCard({
  method, cfg, onChange
}: {
  method: string
  cfg: MethodCfg
  onChange: (method: string, cfg: MethodCfg) => void
}) {
  const m = METHODS[method]
  const [newMat, setNewMat]   = useState('')
  const [newQual, setNewQual] = useState('')
  const [newColorFor, setNewColorFor] = useState<Record<number, string>>({})

  const inpS:  React.CSSProperties = { padding:'6px 8px', border:'1.5px solid #d1d5db', borderRadius:6, fontSize:13, fontFamily:'inherit', outline:'none' }
  const delBtn: React.CSSProperties = { background:'#fef2f2', color:'#dc2626', border:'1px solid #fca5a5', borderRadius:6, width:28, height:28, cursor:'pointer', fontSize:13, flexShrink:0, lineHeight:1 }
  const addBtn: React.CSSProperties = { background:'#2563eb', color:'#fff', border:'none', borderRadius:6, padding:'6px 12px', cursor:'pointer', fontSize:13, fontWeight:600, flexShrink:0 }
  const secTitle: React.CSSProperties = { fontSize:11, fontWeight:700, color:'#374151', textTransform:'uppercase' as const, letterSpacing:'.4px', marginBottom:10, paddingBottom:6, borderBottom:'1px solid #e5e7eb' }

  const setMaterials = (materials: MaterialCfg[]) => onChange(method, { ...cfg, materials })
  const setQualities = (qualities: QualityCfg[]) => onChange(method, { ...cfg, qualities })

  const addMat = () => {
    const n = newMat.trim(); if (!n) return
    if (cfg.materials.some(x => x.name === n)) { alert('이미 있는 소재입니다.'); return }
    setMaterials([...cfg.materials, { name:n, density: DEFAULT_DENSITY[n] ?? 1.0, coefficient: DEFAULT_COEFF[method] ?? 1000, minPrice: 0, maxX: 0, maxY: 0, maxZ: 0, colors: [] }]); setNewMat('')
  }
  const removeMat = (i: number) => setMaterials(cfg.materials.filter((_, idx) => idx !== i))
  const updMatName = (i: number, name: string) => setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, name } : x))
  const updMatDensity = (i: number, val: string) => {
    const v = parseFloat(val); setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, density: isNaN(v) ? 0 : v } : x))
  }
  const updMatCoeff = (i: number, val: string) => {
    const v = parseFloat(val); setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, coefficient: isNaN(v) ? 0 : v } : x))
  }
  const updMatMinPrice = (i: number, val: string) => {
    const v = parseFloat(val); setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, minPrice: isNaN(v) ? 0 : v } : x))
  }
  const updMatMax = (i: number, axis: 'maxX'|'maxY'|'maxZ', val: string) => {
    const v = parseFloat(val); setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, [axis]: isNaN(v) ? 0 : v } : x))
  }
  const addColor = (i: number) => {
    const c = (newColorFor[i] || '').trim(); if (!c) return
    if (cfg.materials[i].colors.includes(c)) { alert('이미 있는 색상입니다.'); return }
    setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, colors:[...x.colors, c] } : x))
    setNewColorFor(p => ({ ...p, [i]: '' }))
  }
  const removeColor = (i: number, c: string) =>
    setMaterials(cfg.materials.map((x, idx) => idx===i ? { ...x, colors: x.colors.filter(v => v !== c) } : x))

  const addQual = () => {
    const n = newQual.trim(); if (!n) return
    if (cfg.qualities.some(q => q.name === n)) { alert('이미 있는 품질입니다.'); return }
    setQualities([...cfg.qualities, { name:n, factor:1.0, infill:100 }]); setNewQual('')
  }
  const removeQual = (i: number) => setQualities(cfg.qualities.filter((_, idx) => idx !== i))
  const updQualName = (i: number, name: string) => setQualities(cfg.qualities.map((q, idx) => idx===i ? { ...q, name } : q))
  const updQualFactor = (i: number, val: string) => {
    const v = parseFloat(val); setQualities(cfg.qualities.map((q, idx) => idx===i ? { ...q, factor: isNaN(v) ? 0 : v } : q))
  }
  const updQualInfill = (i: number, val: string) => {
    const v = parseFloat(val); setQualities(cfg.qualities.map((q, idx) => idx===i ? { ...q, infill: isNaN(v) ? 0 : v } : q))
  }

  return (
    <div style={{
      border: `2px solid ${cfg.enabled ? '#2563eb' : '#e5e7eb'}`,
      borderRadius: 12, overflow: 'hidden', marginBottom: 16,
      opacity: cfg.enabled ? 1 : 0.55, transition: 'all .2s'
    }}>
      {/* 헤더 */}
      <div style={{
        display:'flex', justifyContent:'space-between', alignItems:'center', padding:'12px 18px',
        background: cfg.enabled ? '#eff6ff' : '#f9fafb',
        borderBottom: `1px solid ${cfg.enabled ? '#bfdbfe' : '#e5e7eb'}`
      }}>
        <div>
          <span style={{ fontSize:16, fontWeight:700, color: cfg.enabled?'#2563eb':'#9ca3af' }}>{m.label}</span>
          <span style={{ fontSize:12, color:'#6b7280', marginLeft:8 }}>{m.sub}</span>
        </div>
        <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer' }}>
          <span style={{ fontSize:12, color:'#6b7280' }}>{cfg.enabled ? '활성' : '비활성'}</span>
          <div onClick={() => onChange(method, { ...cfg, enabled: !cfg.enabled })}
            style={{ width:44, height:24, borderRadius:12, cursor:'pointer',
              background: cfg.enabled ? '#2563eb' : '#d1d5db', position:'relative', transition:'background .2s' }}>
            <div style={{ position:'absolute', top:3, left: cfg.enabled ? 23 : 3, width:18, height:18,
              borderRadius:'50%', background:'#fff', transition:'left .2s', boxShadow:'0 1px 3px rgba(0,0,0,.2)' }}/>
          </div>
        </label>
      </div>

      {cfg.enabled && (
        <div style={{ padding:'16px 18px' }}>
          {/* 혼잡 안내 / 접수 마감 기준 (진행 중 작업 수 기준) */}
          <div style={{ marginBottom:18, padding:'12px 14px', background:'#fffbeb', border:'1px solid #fde68a', borderRadius:8 }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
              <span style={{ fontSize:13, fontWeight:700, color:'#92400e' }}>혼잡 안내 기준</span>
              <input type="number" step="1" min={0} value={cfg.dailyLimit ?? 0}
                onChange={e => onChange(method, { ...cfg, dailyLimit: parseInt(e.target.value) || 0 })}
                style={{ ...inpS, width:80, fontWeight:700 }} />
              <span style={{ fontSize:12, color:'#92400e' }}>건 이상 진행 중</span>
            </div>
            <p style={{ fontSize:11, color:'#b45309', margin:'8px 0 12px' }}>
              현재 진행 중(배송 준비 단계 전)인 이 방식 작업이 기준 건수 이상이면, 고객 화면에 &quot;작업 대기가 많아 시간이 더 걸릴 수 있다&quot;는 안내가 표시됩니다. 접수는 정상 진행됩니다. (0 = 안내 없음)
            </p>
            <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', paddingTop:12, borderTop:'1px solid #fde68a' }}>
              <span style={{ fontSize:13, fontWeight:700, color:'#b91c1c' }}>접수 마감 기준</span>
              <input type="number" step="1" min={0} value={cfg.capacityLimit ?? 0}
                onChange={e => onChange(method, { ...cfg, capacityLimit: parseInt(e.target.value) || 0 })}
                style={{ ...inpS, width:80, fontWeight:700 }} />
              <span style={{ fontSize:12, color:'#b91c1c' }}>건 이상 진행 중</span>
            </div>
            <p style={{ fontSize:11, color:'#b91c1c', margin:'8px 0 0' }}>
              현재 진행 중인 이 방식 작업이 기준 건수 이상이면, 고객이 이 방식으로 <b>접수할 수 없습니다</b>(1단계에서 &quot;접수 마감&quot; 표시). 작업이 처리되어 진행 중 건수가 줄면 자동으로 다시 접수가 열립니다. (0 = 마감 없음)
            </p>
          </div>

          {method==='FDM' && (
            <div style={{ marginBottom:18, padding:'12px 14px', background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:8 }}>
              <div style={{ fontSize:13, fontWeight:700, color:'#1e40af', marginBottom:8 }}>FDM 정밀 견적 설정</div>
              <div style={{ display:'flex', alignItems:'center', gap:14, flexWrap:'wrap' }}>
                <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                  <span style={{ fontSize:12, color:'#374151' }}>실효 외피두께</span>
                  <input type="number" step="0.1" min={0} value={cfg.shellThickness ?? 1.1}
                    onChange={e => onChange(method, { ...cfg, shellThickness: parseFloat(e.target.value) || 0 })}
                    style={{ ...inpS, width:70, fontWeight:700 }} />
                  <span style={{ fontSize:12, color:'#6b7280' }}>mm</span>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                  <span style={{ fontSize:12, color:'#374151' }}>손실 보정계수</span>
                  <input type="number" step="0.01" min={1} value={cfg.lossFactor ?? 1.04}
                    onChange={e => onChange(method, { ...cfg, lossFactor: parseFloat(e.target.value) || 1 })}
                    style={{ ...inpS, width:70, fontWeight:700 }} />
                </div>
              </div>
              <p style={{ fontSize:11, color:'#1e40af', margin:'8px 0 0', lineHeight:1.6 }}>
                금액 = 밀도 × (외피부피 + 내부부피 × 채움율) × 수량 × 손실계수 × <b>단가계수(원/g)</b> × 품질보정값<br/>
                외피부피 = 표면적 × 실효외피두께. 외벽 3줄·바닥/천장 4층이면 대략 1.0~1.2mm 권장, 손실계수는 1.03~1.05 권장.
              </p>
            </div>
          )}

          {/* 소재 & 색상 & 단가계수 */}
          <div style={{ marginBottom:18 }}>
            <div style={secTitle}>소재 &amp; 밀도 &amp; 단가계수 &amp; 최소금액 &amp; 색상 <span style={{ color:'#9ca3af', fontWeight:400 }}>({cfg.materials.length})</span></div>
            <p style={{ fontSize:11, color:'#6b7280', margin:'0 0 10px' }}>
              {method==='FDM'
                ? <>FDM 예상금액은 위 <b>FDM 정밀 견적 설정</b>의 수식으로 계산됩니다. <b>단가계수는 원/g(무게 기준)</b>입니다. 계산값이 <b>최소금액</b>보다 작으면 최소금액으로 적용됩니다(0이면 미적용).</>
                : <>예상금액 = 부피 × 밀도 × <b>단가계수(소재별)</b> × 수량 × 품질보정값 × 재료비율 &nbsp;|&nbsp; 계산값이 <b>최소금액</b>보다 작으면 최소금액으로 적용됩니다(0이면 미적용).</>}
            </p>
            {cfg.materials.map((mat, i) => (
              <div key={i} style={{ border:'1px solid #e5e7eb', borderRadius:8, padding:'10px 12px', marginBottom:8, background:'#fff' }}>
                <div style={{ display:'flex', gap:8, alignItems:'center', marginBottom:8, flexWrap:'wrap' }}>
                  <input value={mat.name} onChange={e => updMatName(i, e.target.value)} placeholder="소재명"
                    style={{ ...inpS, flex:1, minWidth:90, fontWeight:600 }} />
                  <div style={{ display:'flex', alignItems:'center', gap:4, flexShrink:0 }}>
                    <span style={{ fontSize:11, color:'#6b7280' }}>밀도</span>
                    <input type="number" step="0.01" min={0} value={mat.density}
                      onChange={e => updMatDensity(i, e.target.value)} style={{ ...inpS, width:60 }} />
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:4, flexShrink:0 }}>
                    <span style={{ fontSize:11, color:'#6b7280' }}>단가계수</span>
                    <input type="number" step="1" min={0} value={mat.coefficient}
                      onChange={e => updMatCoeff(i, e.target.value)} style={{ ...inpS, width:80, fontWeight:700 }} />
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:4, flexShrink:0 }}>
                    <span style={{ fontSize:11, color:'#6b7280' }}>최소금액</span>
                    <input type="number" step="100" min={0} value={mat.minPrice}
                      onChange={e => updMatMinPrice(i, e.target.value)} style={{ ...inpS, width:90 }} />
                  </div>
                  <button onClick={() => removeMat(i)} title="소재 삭제" style={delBtn}>×</button>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:8, flexWrap:'wrap' }}>
                  <span style={{ fontSize:11, color:'#6b7280', fontWeight:700 }}>최대 출력 사이즈(mm)</span>
                  {(['maxX','maxY','maxZ'] as const).map(ax => (
                    <div key={ax} style={{ display:'flex', alignItems:'center', gap:3 }}>
                      <span style={{ fontSize:11, color:'#9ca3af' }}>{ax==='maxX'?'X':ax==='maxY'?'Y':'Z'}</span>
                      <input type="number" step="1" min={0} value={mat[ax]}
                        onChange={e => updMatMax(i, ax, e.target.value)} style={{ ...inpS, width:64 }} />
                    </div>
                  ))}
                  <span style={{ fontSize:10, color:'#9ca3af' }}>0 = 무제한</span>
                </div>
                <div style={{ display:'flex', flexWrap:'wrap', gap:6, alignItems:'center' }}>
                  <span style={{ fontSize:11, color:'#9ca3af', fontWeight:700 }}>색상:</span>
                  {mat.colors.map(c => (
                    <span key={c} style={{ display:'inline-flex', alignItems:'center', gap:4, background:'#eff6ff',
                      border:'1px solid #bfdbfe', borderRadius:6, padding:'3px 8px', fontSize:12 }}>
                      {c}
                      <span onClick={() => removeColor(i, c)} style={{ cursor:'pointer', color:'#9ca3af', fontWeight:700 }}>×</span>
                    </span>
                  ))}
                  {mat.colors.length === 0 && <span style={{ fontSize:11, color:'#dc2626' }}>색상을 1개 이상 추가하세요</span>}
                  <span style={{ display:'inline-flex', gap:4, alignItems:'center' }}>
                    <input value={newColorFor[i] || ''} onChange={e => setNewColorFor(p => ({ ...p, [i]: e.target.value }))}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addColor(i) } }}
                      placeholder="색상 추가" style={{ ...inpS, width:96, padding:'4px 7px' }} />
                    <button onClick={() => addColor(i)} style={{ ...addBtn, padding:'5px 10px' }}>+</button>
                  </span>
                </div>
              </div>
            ))}
            <div style={{ display:'flex', gap:6, marginTop:4 }}>
              <input value={newMat} onChange={e => setNewMat(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addMat() } }}
                placeholder="새 소재명 입력 (예: PLA)" style={{ ...inpS, flex:1 }} />
              <button onClick={addMat} style={addBtn}>+ 소재 추가</button>
            </div>
          </div>

          {/* 품질 & 보정값 & 채움율 */}
          <div>
            <div style={secTitle}>품질 &amp; 보정값 &amp; {method==='FDM'?'채움율':'재료비율'} <span style={{ color:'#9ca3af', fontWeight:400 }}>({cfg.qualities.length})</span></div>
            {cfg.qualities.map((q, i) => (
              <div key={i} style={{ display:'flex', gap:8, alignItems:'center', marginBottom:8, flexWrap:'wrap' }}>
                <input value={q.name} onChange={e => updQualName(i, e.target.value)} placeholder="품질명"
                  style={{ ...inpS, flex:1, minWidth:90 }} />
                <div style={{ display:'flex', alignItems:'center', gap:4, flexShrink:0 }}>
                  <span style={{ fontSize:11, color:'#6b7280' }}>보정값</span>
                  <input type="number" step="0.1" min={0} value={q.factor}
                    onChange={e => updQualFactor(i, e.target.value)} style={{ ...inpS, width:60 }} />
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:4, flexShrink:0 }}>
                  <span style={{ fontSize:11, color:'#6b7280' }}>{method==='FDM'?'채움율':'재료비율'}</span>
                  <input type="number" step="1" min={0} max={100} value={q.infill ?? 100}
                    onChange={e => updQualInfill(i, e.target.value)} style={{ ...inpS, width:64, fontWeight:700 }} />
                  <span style={{ fontSize:11, color:'#9ca3af' }}>%</span>
                </div>
                <button onClick={() => removeQual(i)} title="품질 삭제" style={delBtn}>×</button>
              </div>
            ))}
            <div style={{ display:'flex', gap:6, marginTop:4 }}>
              <input value={newQual} onChange={e => setNewQual(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addQual() } }}
                placeholder="새 품질명 입력 (예: 표준 0.2mm)" style={{ ...inpS, flex:1 }} />
              <button onClick={addQual} style={addBtn}>+ 품질 추가</button>
            </div>
            <p style={{ fontSize:11, color:'#9ca3af', marginTop:6 }}>
              보정값 1.0 = 기본가. {method==='FDM'
                ? <><b>채움율(%)</b>은 내부 채움(infill) 비율입니다. 예) 15% 채움 → 15, 45% 채움 → 45. FDM은 외피(100%)+내부(채움율)로 재료 소모량을 계산합니다.</>
                : <><b>재료비율(%)</b>은 부피 기준 금액에 곱하는 비율입니다(100 = 그대로).</>}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

// ── 메인 ──
export default function AdminPage() {
  const [adminId, setAdminId]       = useState('')
  const [password, setPassword]     = useState('')
  const [failCount, setFailCount]   = useState(0)
  const [locked, setLocked]         = useState(false)
  const [authed, setAuthed]         = useState(false)
  const [quotes, setQuotes]         = useState<Quote[]>([])
  const [sel, setSel]               = useState<Quote | null>(null)
  const [loading, setLoading]       = useState(false)
  const [aForm, setAForm]           = useState({ price:'', days:'', note:'' })
  const [sendApproveEmail, setSendApproveEmail] = useState(true)   // 승인 시 안내 메일 발송 여부(기본 발송)
  const [sendStageEmail, setSendStageEmail] = useState(true)       // 단계 전환(결제확인~발송완료) 시 안내 메일 발송 여부(기본 발송)
  const [commentDraft, setCommentDraft] = useState('')             // 작업 코멘트 입력값
  const [filter, setFilter]         = useState<'all'|'pending'|'approved'|'rejected'|'shipped'|'as'|'deleted'>('all')
  const [tab, setTab]               = useState<'quotes'|'settings'>('quotes')
  const [editSettings, setEditSettings] = useState<PrintOptions | null>(null)
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [shipTiers, setShipTiers] = useState<ShippingTier[]>([...DEFAULT_SHIPPING_TIERS])
  const [freeThreshold, setFreeThreshold] = useState<number>(50000)
  const [meshCfg, setMeshCfg] = useState<MeshCheckCfg>({ ...DEFAULT_MESH_CHECK })
  const [savingSettings, setSavingSettings] = useState(false)
  const [showIssueForm, setShowIssueForm] = useState(false)
  const [issueDraft, setIssueDraft]     = useState('')
  const [selectedIds, setSelectedIds]   = useState<string[]>([])
  const [search, setSearch]             = useState('')
  const [visibleCount, setVisibleCount] = useState(30)

  const fetchQuotes = async (id: string, pw: string) => {
    const res = await fetch('/api/quotes', { headers: { 'x-admin-password': pw, 'x-admin-id': id } })
    if (!res.ok) throw new Error('인증 실패')
    return res.json() as Promise<Quote[]>
  }

  const MAX_LOGIN_TRIES = 5
  const login = async () => {
    if (locked) return
    setLoading(true)
    try {
      const data = await fetchQuotes(adminId, password)
      setQuotes(data); setAuthed(true); setFailCount(0)
    } catch {
      const next = failCount + 1
      setFailCount(next)
      if (next >= MAX_LOGIN_TRIES) {
        setLocked(true)
        setTimeout(() => { setLocked(false); setFailCount(0) }, 60000)
      }
    }
    finally { setLoading(false) }
  }

  const refresh = async () => {
    const data = await fetchQuotes(adminId, password); setQuotes(data)
  }

  // ── 보유기간 만료 견적 자동 삭제 (관리자 접속 시 1회) ──
  const purgedRef = useRef(false)
  useEffect(() => {
    if (!authed || purgedRef.current) return
    const now = Date.now()
    const expired = quotes.filter(q => !q.deleted_at && (now - new Date(q.created_at).getTime() > RETENTION_MS))
    if (expired.length === 0) return
    purgedRef.current = true
    ;(async () => {
      for (const q of expired) {
        try {
          await fetch(`/api/quotes/${q.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
            body: JSON.stringify({ action: 'soft_delete', reason: '개인정보 보관기간 만료로 인한 자동 삭제' })
          })
        } catch {}
      }
      refresh()
    })()
  }, [authed, quotes])

  // 배송비 구간표·무료기준을 마운트 시 로딩 — 견적 상세의 배송비 계산이
  // (설정 탭을 열지 않아도) 고객 화면·이메일과 동일한 실제 설정값을 쓰도록 보장.
  useEffect(() => {
    fetch(`/api/settings?key=shipping_tiers&t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(raw => { setShipTiers(normalizeShippingTiers(raw)); setFreeThreshold(freeShipThreshold(raw)) })
      .catch(() => {})
  }, [])

  const loadSettings = async () => {
    try {
      const res  = await fetch('/api/settings')
      const raw  = await res.json()
      const normalized = normalizeSettings(raw)
      setEditSettings(normalized)
      try {
        const r2 = await fetch('/api/settings?key=shipping_tiers')
        const v2 = await r2.json()
        setShipTiers(normalizeShippingTiers(v2))
        setFreeThreshold(freeShipThreshold(v2))
      } catch { setShipTiers([...DEFAULT_SHIPPING_TIERS]) }
      try {
        const r3 = await fetch('/api/settings?key=mesh_check')
        const v3 = await r3.json()
        setMeshCfg(normalizeMeshCheck(v3))
      } catch { setMeshCfg({ ...DEFAULT_MESH_CHECK }) }
      setSettingsDirty(false)
    } catch(e) { console.error(e) }
  }

  const saveSettings = async () => {
    if (!editSettings) return
    // 검증: 활성 방식별로 단가계수·소재·색상·품질 확인
    for (const [method, cfg] of Object.entries(editSettings) as [string, MethodCfg][]) {
      if (!cfg.enabled) continue
      if (!cfg.materials.length) { alert(`${method}: 소재를 최소 1개 추가하세요.`); return }
      for (const mat of cfg.materials) {
        if (!mat.name.trim())      { alert(`${method}: 소재명을 입력하세요.`); return }
        if (!mat.density || mat.density <= 0) { alert(`${method} · ${mat.name}: 밀도를 0보다 크게 입력하세요.`); return }
        if (!mat.coefficient || mat.coefficient <= 0) { alert(`${method} · ${mat.name}: 단가계수를 0보다 크게 입력하세요.`); return }
        if (!mat.colors.length)    { alert(`${method} · ${mat.name}: 색상을 최소 1개 추가하세요.`); return }
      }
      if (!cfg.qualities.length) { alert(`${method}: 품질을 최소 1개 추가하세요.`); return }
      for (const q of cfg.qualities) {
        if (!q.name.trim())        { alert(`${method}: 품질명을 입력하세요.`); return }
        if (!q.factor || q.factor <= 0) { alert(`${method} · ${q.name}: 보정값을 0보다 크게 입력하세요.`); return }
      }
    }
    const activeCount = Object.values(editSettings).filter((c: any) => c.enabled).length
    if (activeCount === 0) { alert('최소 1개의 출력 방식을 활성화해야 합니다.'); return }
    if (!meshCfg.vertexMergeMm || meshCfg.vertexMergeMm <= 0) { alert('메시 이상 감지: 정점 병합 오차 범위를 0보다 크게 입력하세요.'); return }
    if (meshCfg.anomalyThreshold < 0) { alert('메시 이상 감지: 이상 변 임계값을 0 이상으로 입력하세요.'); return }
    if (meshCfg.junkEnabled && (meshCfg.junkTriPct <= 0 || meshCfg.junkSizePct <= 0)) { alert('미세 부스러기 감지: 삼각형/크기 비율 임계값을 0보다 크게 입력하세요.'); return }
    if (meshCfg.gapEnabled && meshCfg.gapMinMm <= 0) { alert('좁은 간격 감지: 최소 간격(mm)을 0보다 크게 입력하세요.'); return }

    if (!confirm('설정을 저장하시겠습니까?')) return
    setSavingSettings(true)
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ key: 'print_options', value: editSettings })
      })
      const json = await res.json()
      if (!json.ok && json.error) throw new Error(json.error)
      // 배송비 구간 저장
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ key: 'shipping_tiers', value: { tiers: shipTiers, freeThreshold: Number(freeThreshold) || 0 } })
      })
      // 메시 이상 감지 오차 설정 저장
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ key: 'mesh_check', value: meshCfg })
      })
      setSettingsDirty(false)
      alert('설정이 저장되었습니다. 고객 견적 페이지에 즉시 반영됩니다.')
      loadSettings()
    } catch(e:any) { alert('오류: ' + e.message) }
    finally { setSavingSettings(false) }
  }

  const updateMethodCfg = (method: string, cfg: MethodCfg) => {
    setEditSettings((prev) => prev ? ({ ...prev, [method]: cfg }) : prev)
    setSettingsDirty(true)
  }

  const decide = async (status: 'approved'|'rejected') => {
    if (!sel) return
    setLoading(true)
    try {
      // 확정 금액/납기 미입력 시 기존 정보(자동 견적가 / 예상 납기)로 확정
      const finalPrice = aForm.price.trim()
        ? (parseInt(aForm.price.replace(/\D/g,'')) || null)
        : (sel.auto_price ?? null)
      const finalDays = aForm.days.trim() || calcDays(sel.method, sel.qty)

      const res = await fetch(`/api/quotes/${sel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({
          action: status === 'approved' ? 'approve' : 'reject',
          final_price: finalPrice,
          final_days: finalDays,
          admin_note: aForm.note,
          send_email: status === 'approved' ? sendApproveEmail : true,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json.ok) throw new Error(json.error || '처리에 실패했습니다.')

      alert(status === 'approved'
        ? (sendApproveEmail
            ? '견적이 확정되었으며, 고객에게 확정 메일이 발송되었습니다.'
            : '견적이 확정되었습니다. (안내 메일은 발송하지 않았습니다.)')
        : '견적이 거절 처리되었습니다.')
      await refresh(); setSel(null)
    } catch (e: any) { alert('오류: ' + e.message) }
    finally { setLoading(false) }
  }

  const changeStatus = async (next: string, label: string) => {
    if (!sel) return
    if (!confirm(`"${label}"을(를) 진행하시겠습니까?\n${sendStageEmail ? '고객에게 안내 메일이 발송됩니다.' : '안내 메일은 발송하지 않습니다.'}`)) return
    setLoading(true)
    try {
      const res = await fetch(`/api/quotes/${sel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ action: 'change_status', status: next, send_email: sendStageEmail })
      })
      const json = await res.json()
      if (!json.ok) throw new Error(json.error)
      alert(sendStageEmail
        ? `'${label}'가 완료되었으며, 고객에게 안내 메일이 발송되었습니다.`
        : `'${label}'가 완료되었습니다. (안내 메일은 발송하지 않았습니다.)`)
      setSel({ ...sel, status: next, stage_times: { ...(sel.stage_times || {}), [next]: new Date().toISOString() } } as Quote)
      refresh()
    } catch(e:any) { alert('오류: ' + e.message) }
    finally { setLoading(false) }
  }

  // 작업 코멘트 작성 (작성 시각 자동 기록)
  const addComment = async () => {
    if (!sel) return
    const text = commentDraft.trim()
    if (!text) { alert('코멘트 내용을 입력하세요'); return }
    setLoading(true)
    try {
      const res = await fetch(`/api/quotes/${sel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ action: 'add_comment', comment: text })
      })
      const json = await res.json()
      if (!json.ok) throw new Error(json.error)
      setSel({ ...sel, admin_comments: json.comments } as Quote)
      setCommentDraft('')
      refresh()
    } catch(e:any) { alert('오류: ' + e.message) }
    finally { setLoading(false) }
  }

  const deleteComment = async (at: string) => {
    if (!sel) return
    if (!confirm('이 코멘트를 삭제하시겠습니까?')) return
    setLoading(true)
    try {
      const res = await fetch(`/api/quotes/${sel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ action: 'delete_comment', at })
      })
      const json = await res.json()
      if (!json.ok) throw new Error(json.error)
      setSel({ ...sel, admin_comments: json.comments } as Quote)
      refresh()
    } catch(e:any) { alert('오류: ' + e.message) }
    finally { setLoading(false) }
  }

  const activeQuotes  = quotes.filter(q => !q.deleted_at)
  const deletedQuotes = quotes.filter(q => !!q.deleted_at)
  const isAS = (q: Quote) => /AS\d+$/i.test(q.quote_no)
  const filtered =
    filter === 'deleted' ? deletedQuotes :
    filter === 'as'      ? activeQuotes.filter(isAS) :
    filter === 'shipped' ? activeQuotes.filter(q => q.status === 'shipped') :
    filter === 'all'     ? activeQuotes :
                           activeQuotes.filter(q => q.status === filter)
  const counts = {
    all:      activeQuotes.length,
    pending:  activeQuotes.filter(q=>q.status==='pending').length,
    approved: activeQuotes.filter(q=>q.status==='approved').length,
    rejected: activeQuotes.filter(q=>q.status==='rejected').length,
    shipped:  activeQuotes.filter(q=>q.status==='shipped').length,
    as:       activeQuotes.filter(isAS).length,
    deleted:  deletedQuotes.length,
  }
  // 검색(견적번호·이름·이메일·업체명·연락처·고객 확인번호) + 페이지네이션
  const kw = search.trim().toLowerCase()
  const searched = kw
    ? filtered.filter(q => [q.quote_no, q.name, q.email, q.company, q.phone, (q as any).tracking_code]
        .some(v => (v || '').toLowerCase().includes(kw)))
    : filtered
  const pageItems = searched.slice(0, visibleCount)

  // ── 선택 삭제(소프트) ──
  const toggleSelect = (id: string) =>
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])

  const bulkDelete = async () => {
    if (selectedIds.length === 0) { alert('삭제할 견적을 선택하세요.'); return }
    if (!confirm(`선택한 ${selectedIds.length}건을 삭제하시겠습니까?\n삭제 후에는 '삭제' 탭에서 요약만 확인할 수 있으며, 업로드된 파일은 제거됩니다.`)) return
    setLoading(true)
    try {
      for (const id of selectedIds) {
        const res = await fetch(`/api/quotes/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
          body: JSON.stringify({ action: 'soft_delete' })
        })
        const json = await res.json()
        if (!json.ok) throw new Error(json.error)
      }
      if (sel && selectedIds.includes(sel.id)) setSel(null)
      setSelectedIds([])
      await refresh()
    } catch(e:any) { alert('삭제 오류: ' + e.message) }
    finally { setLoading(false) }
  }

  // ── 문제 상황 접수 (내용 작성) ──
  const submitIssue = async () => {
    if (!sel) return
    const text = issueDraft.trim()
    if (!text) { alert('문제 상황 내용을 입력하세요.'); return }
    setLoading(true)
    try {
      const res = await fetch(`/api/quotes/${sel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ action: 'report_issue', issue_note: text })
      })
      const json = await res.json()
      if (!json.ok) throw new Error(json.error)
      alert('문제 상황이 접수되었으며, 고객에게 내용이 포함된 안내 메일이 발송되었습니다.')
      setSel({ ...sel, status: 'issue_reported', issue_note: text,
        stage_times: { ...(sel.stage_times || {}), issue_reported: new Date().toISOString() } } as Quote)
      setShowIssueForm(false); setIssueDraft('')
      refresh()
    } catch(e:any) { alert('오류: ' + e.message) }
    finally { setLoading(false) }
  }

  // ── A/S 접수: 동일 내용 새 견적 생성 ──
  const createAS = async () => {
    if (!sel) return
    if (!confirm(`${sel.quote_no} 건에 대한 A/S 견적을 새로 생성하시겠습니까?\n동일 내용의 '검토 중' 견적이 만들어집니다.`)) return
    setLoading(true)
    try {
      const res = await fetch(`/api/quotes/${sel.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
        body: JSON.stringify({ action: 'create_as' })
      })
      const json = await res.json()
      if (!json.ok) throw new Error(json.error)
      alert(`A/S 견적 ${json.quote_no} 이(가) '검토 중' 상태로 생성되었습니다.`)
      setSel(null)
      await refresh()
    } catch(e:any) { alert('오류: ' + e.message) }
    finally { setLoading(false) }
  }

  // ── 로그인 화면 ──
  if (!authed) return (
    <div style={{ maxWidth:400, margin:'80px auto', padding:24 }}>
      <div style={{ textAlign:'center', marginBottom:32 }}>
        <h2 style={{ fontSize:20, fontWeight:700 }}>관리자 로그인</h2>
        <p style={{ color:'#6b7280', marginTop:4 }}>3D 프린팅 견적 관리 시스템</p>
      </div>
      <div style={S.card}><div style={S.body}>
        <div style={S.grp}>
          <label style={S.lbl}>관리자 아이디</label>
          <input type="text" value={adminId} onChange={e=>setAdminId(e.target.value)}
            onKeyDown={e=>e.key==='Enter'&&login()} style={S.inp} placeholder="아이디 입력" autoFocus
            autoComplete="username" />
        </div>
        <div style={{ ...S.grp, marginTop:14 }}>
          <label style={S.lbl}>관리자 비밀번호</label>
          <input type="password" value={password} onChange={e=>setPassword(e.target.value)}
            onKeyDown={e=>e.key==='Enter'&&login()} style={S.inp} placeholder="비밀번호 입력"
            autoComplete="current-password" />
        </div>
        {locked ? (
          <div style={{ marginTop:10, fontSize:13, color:'#dc2626', fontWeight:600 }}>
            시도 횟수를 초과했습니다. 약 1분 후 다시 시도해 주세요.
          </div>
        ) : failCount > 0 ? (
          <div style={{ marginTop:10, fontSize:13, color:'#dc2626' }}>
            아이디 또는 비밀번호가 올바르지 않습니다. (남은 시도: {MAX_LOGIN_TRIES - failCount}/{MAX_LOGIN_TRIES}회)
          </div>
        ) : null}
        <button style={{ ...S.btn, background:(loading||locked)?'#9ca3af':'#2563eb', color:'#fff', width:'100%', justifyContent:'center', marginTop:16, cursor:(loading||locked)?'not-allowed':'pointer' }}
          onClick={login} disabled={loading||locked}>
          {loading ? '확인 중...' : '로그인'}
        </button>
      </div></div>
    </div>
  )

  // ── 상세 화면 ──
  if (sel) return (
    <div style={S.wrap}>
      <button style={{ ...S.sBtn, marginBottom:20 }} onClick={()=>{ setSel(null); setShowIssueForm(false) }}>← 목록으로</button>
      <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:20 }}>
        <span style={{ fontSize:18, fontWeight:700 }}>{sel.quote_no}</span>
        <span style={{ padding:'3px 12px', borderRadius:20, fontSize:12, fontWeight:600, ...BADGE[sel.status] }}>
          {BADGE_LABEL[sel.status]}
        </span>
        <span style={{ fontSize:13, color:'#9ca3af' }}>{new Date(sel.created_at).toLocaleString('ko-KR')}</span>
      </div>

      {sel.status !== 'rejected' && <Milestone quote={sel} />}

      <Section title="견적 정보" style={{ marginBottom:12 }}>
        {(sel as any).tracking_code && (
          <div style={{ marginBottom:12, padding:'10px 14px', background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:8, display:'flex', alignItems:'center', justifyContent:'space-between', gap:10 }}>
            <span style={{ fontSize:12, color:'#1e40af', fontWeight:600 }}>고객 확인번호</span>
            <span style={{ fontSize:15, fontWeight:800, color:'#1e40af', letterSpacing:'0.5px', fontFamily:'monospace' }}>{(sel as any).tracking_code}</span>
          </div>
        )}
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
          <Info label="견적 번호" value={sel.quote_no} />
          <div style={{ marginBottom:12 }}>
            <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6b7280', marginBottom:6 }}>다음 단계 처리</label>
            {sel.status === 'pending' && (
              <div style={{ fontSize:13, color:'#92400e', background:'#fffbeb', border:'1px solid #fcd34d', borderRadius:8, padding:'9px 12px' }}>
                아래 <b>관리자 결정</b>에서 금액·납기를 입력해 <b>승인</b>하거나 거절하세요.
              </div>
            )}
            {sel.status === 'shipping_ready' && (
              <div style={{ fontSize:13, color:'#134e4a', background:'#f0fdfa', border:'1px solid #5eead4', borderRadius:8, padding:'9px 12px' }}>
                아래 <b>송장번호</b>를 입력하면 발송 완료 처리되고 메일이 발송됩니다.
              </div>
            )}
            {sel.status === 'shipped' && (
              <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                <div style={{ fontSize:13, color:'#15803d', background:'#f0fdf4', border:'1px solid #86efac', borderRadius:8, padding:'9px 12px' }}>
                  모든 단계가 완료되었습니다.
                </div>
                <button onClick={createAS} disabled={loading}
                  style={{ ...S.sBtn, color:'#b45309', border:'1.5px solid #fcd34d', background:'#fffbeb', width:'100%', justifyContent:'center' }}>
                  A/S 접수 (동일 내용 새 견적 생성)
                </button>
              </div>
            )}
            {sel.status === 'rejected' && (
              <div style={{ fontSize:13, color:'#7f1d1d', background:'#fef2f2', border:'1px solid #fca5a5', borderRadius:8, padding:'9px 12px' }}>
                거절 처리된 견적입니다.
              </div>
            )}
            {sel.status === 'issue_reported' && (
              <div style={{ fontSize:13, color:'#991b1b', background:'#fef2f2', border:'1px solid #fca5a5', borderRadius:8, padding:'9px 12px' }}>
                문제 상황 처리 중입니다. 아래에서 내용을 관리하세요.
              </div>
            )}
            {NEXT_STEP[sel.status] && (
              <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, color:'#374151', cursor:'pointer', userSelect:'none' }}>
                  <input type="checkbox" checked={sendStageEmail}
                    onChange={e=>setSendStageEmail(e.target.checked)}
                    style={{ width:16, height:16, cursor:'pointer' }} />
                  안내 메일 발송
                </label>
                <button onClick={()=>changeStatus(NEXT_STEP[sel.status].next, NEXT_STEP[sel.status].label)} disabled={loading}
                  style={{ ...S.btn, background:'#2563eb', color:'#fff', width:'100%', justifyContent:'center' }}>
                  {loading ? '처리 중...' : `${NEXT_STEP[sel.status].label} ${sendStageEmail ? '→' : '(메일 미발송) →'}`}
                </button>
                <button onClick={()=>{ setIssueDraft((sel.issue_note as string)||''); setShowIssueForm(true) }} disabled={loading}
                  style={{ ...S.sBtn, color:'#dc2626', border:'1.5px solid #fca5a5', width:'100%', justifyContent:'center' }}>
                  문제 상황 접수
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 문제 상황 내용 작성 폼 */}
        {showIssueForm && (
          <div style={{ marginTop:12, paddingTop:12, borderTop:'1px solid #e5e7eb' }}>
            <label style={{ display:'block', fontSize:12, fontWeight:700, color:'#dc2626', marginBottom:6 }}>문제 상황 내용 (고객에게 메일로 전달됩니다)</label>
            <textarea value={issueDraft} onChange={e=>setIssueDraft(e.target.value)}
              placeholder="발생한 문제 상황을 상세히 입력하세요..."
              style={{ width:'100%', padding:'10px 12px', border:'1.5px solid #d1d5db', borderRadius:8, fontSize:13, minHeight:90, resize:'vertical', fontFamily:'inherit' }} />
            <div style={{ display:'flex', justifyContent:'flex-end', gap:8, marginTop:8 }}>
              <button onClick={()=>{ setShowIssueForm(false); setIssueDraft('') }} disabled={loading}
                style={{ ...S.sBtn }}>취소</button>
              <button onClick={submitIssue} disabled={loading}
                style={{ ...S.btn, background:'#dc2626', color:'#fff' }}>
                {loading ? '접수 중...' : '문제 상황 접수 및 메일 발송'}
              </button>
            </div>
          </div>
        )}
        {sel.status === 'shipping_ready' && (
          <div style={{ marginTop:12, paddingTop:12, borderTop:'1px solid #e5e7eb' }}>
            <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6b7280', marginBottom:6 }}>배송사 / 송장번호</label>
            <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, color:'#374151', cursor:'pointer', userSelect:'none', marginBottom:8 }}>
              <input type="checkbox" checked={sendStageEmail}
                onChange={e=>setSendStageEmail(e.target.checked)}
                style={{ width:16, height:16, cursor:'pointer' }} />
              안내 메일 발송
            </label>
            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
              <select id={`carrier-${sel.id}`} defaultValue={(sel as any).shipping_company || COURIERS[0]}
                style={{ padding:'8px 10px', border:'1.5px solid #d1d5db', borderRadius:8, fontSize:13, minWidth:140 }}>
                {COURIERS.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <input type="text" placeholder="송장번호 입력" defaultValue={(sel as any).tracking_number || ''}
                id={`tracking-${sel.id}`}
                style={{ flex:1, minWidth:140, padding:'8px 10px', border:'1.5px solid #d1d5db', borderRadius:8, fontSize:13 }} />
              <button onClick={async () => {
                const carrierEl  = document.getElementById(`carrier-${sel.id}`) as HTMLSelectElement
                const input      = document.getElementById(`tracking-${sel.id}`) as HTMLInputElement
                const carrier    = carrierEl?.value || ''
                const trackingNo = input?.value.trim()
                if (!carrier)    { alert('배송사를 선택하세요'); return }
                if (!trackingNo && carrier !== '직접 수령') { alert('송장번호를 입력하세요'); return }
                if (!confirm(`'${carrier}' / ${trackingNo || '(송장 없음)'} 으로 발송 완료 처리하시겠습니까?\n${sendStageEmail ? '고객에게 배송사·송장번호 안내 메일이 발송됩니다.' : '안내 메일은 발송하지 않습니다.'}`)) return
                try {
                  const res = await fetch(`/api/quotes/${sel.id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
                    body: JSON.stringify({ action: 'ship', shipping_company: carrier, tracking_number: trackingNo, send_email: sendStageEmail })
                  })
                  const json = await res.json()
                  if (!json.ok) throw new Error(json.error)
                  alert(sendStageEmail
                    ? '발송 완료 처리되었으며, 고객에게 배송사·송장번호 안내 메일이 발송되었습니다.'
                    : '발송 완료 처리되었습니다. (안내 메일은 발송하지 않았습니다.)')
                  setSel({ ...sel, status: 'shipped', shipping_company: carrier, tracking_number: trackingNo,
                    stage_times: { ...(sel.stage_times || {}), shipped: new Date().toISOString() } } as Quote)
                  refresh()
                } catch(e:any) { alert('오류: '+e.message) }
              }}
                style={{ padding:'8px 16px', background:'#10b981', color:'#fff', border:'none', borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer' }}>
                {sendStageEmail ? '발송 완료' : '발송 완료 (메일 미발송)'}
              </button>
            </div>
          </div>
        )}
      </Section>

      <Section title="작업 코멘트 (내부용)" style={{ marginBottom:12 }}>
        <div style={{ fontSize:12, color:'#9ca3af', marginBottom:10 }}>※ 고객에게 노출되지 않는 내부 기록입니다. 작성 시 시각이 자동 저장됩니다.</div>
        {(sel.admin_comments && sel.admin_comments.length > 0) ? (
          <div style={{ display:'flex', flexDirection:'column', gap:8, marginBottom:12 }}>
            {[...sel.admin_comments].reverse().map((c) => (
              <div key={c.at} style={{ background:'#f9fafb', border:'1px solid #e5e7eb', borderRadius:8, padding:'9px 12px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:4 }}>
                  <span style={{ fontSize:11, fontWeight:700, color:'#6b7280' }}>{fmtStageTime(c.at)}</span>
                  <button onClick={()=>deleteComment(c.at)} disabled={loading}
                    style={{ fontSize:11, color:'#dc2626', background:'none', border:'none', cursor:'pointer', padding:0 }}>삭제</button>
                </div>
                <div style={{ fontSize:13, color:'#111827', whiteSpace:'pre-wrap' }}>{c.text}</div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize:13, color:'#9ca3af', marginBottom:12 }}>작성된 코멘트가 없습니다.</div>
        )}
        <textarea value={commentDraft} onChange={e=>setCommentDraft(e.target.value)}
          placeholder="작업 관련 코멘트를 입력하세요..."
          style={{ width:'100%', padding:'10px 12px', border:'1.5px solid #d1d5db', borderRadius:8, fontSize:13, minHeight:70, resize:'vertical', fontFamily:'inherit' }} />
        <div style={{ display:'flex', justifyContent:'flex-end', marginTop:8 }}>
          <button onClick={addComment} disabled={loading || !commentDraft.trim()}
            style={{ ...S.btn, background:(loading||!commentDraft.trim())?'#9ca3af':'#2563eb', color:'#fff', cursor:(loading||!commentDraft.trim())?'not-allowed':'pointer' }}>
            {loading ? '저장 중...' : '코멘트 작성'}
          </button>
        </div>
      </Section>

      {sel.as_origin && (
        <Section title="원본(직전) 처리 정보 — A/S" style={{ marginBottom:12 }}>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:12 }}>
            <Info label="원본 견적번호" value={sel.as_origin.quote_no || '-'} />
            <Info label="원본 확정금액" value={sel.as_origin.final_price ? krw(sel.as_origin.final_price) : '-'} />
            <Info label="원본 확정납기" value={sel.as_origin.final_days || '-'} />
            <Info label="원본 배송사"   value={sel.as_origin.shipping_company || '-'} />
            <Info label="원본 송장번호" value={sel.as_origin.tracking_number || '-'} bold />
            <Info label="원본 발송시각" value={fmtStageTime(sel.as_origin.shipped_at) || '-'} />
          </div>
        </Section>
      )}

      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12, marginBottom:12 }}>
        <Section title="고객 정보">
          <Info label="이름" value={`${sel.name} (${sel.company||'개인'})`} />
          <Info label="이메일" value={sel.email} />
          {sel.phone && <Info label="연락처" value={sel.phone} />}
          {sel.address && <Info label="수령 주소" value={sel.address} />}
          <Info label="마케팅 활용 동의" value={sel.marketing_consent ? '동의' : '미동의'} />
          <Info label="현금영수증" value={(sel as any).billing?.cashReceipt ? '요청함' : '요청 안함'} />
          {(sel as any).billing?.cashReceipt && (sel as any).billing?.cash && (<>
            <Info label="— 발급 용도" value={(sel as any).billing.cash.purpose === 'expense' ? '지출증빙용(사업자)' : '소득공제용(개인)'} />
            <Info label="— 발급용 번호" value={(sel as any).billing.cash.number || '-'} />
          </>)}
          <Info label="세금계산서" value={(sel as any).billing?.taxInvoice ? '요청함' : '요청 안함'} />
          {(sel as any).billing?.taxInvoice && (() => {
            const t = (sel as any).billing?.tax
            if (!t) return <Info label="— 발행 정보" value="미입력 (담당자 확인 필요)" />
            return (<>
              <Info label="— 사업자등록번호" value={t.bizNo || '-'} />
              <Info label="— 상호" value={t.company || '-'} />
              <Info label="— 대표자명" value={t.ceo || '-'} />
              <Info label="— 사업장 주소" value={t.address || '-'} />
              <Info label="— 업태 / 종목" value={`${t.bizType || '-'} / ${t.bizItem || '-'}`} />
              <Info label="— 계산서 수신 이메일" value={t.email || '-'} />
              {t.licensePath && (
                <div style={{ display:'flex', alignItems:'center', gap:8, fontSize:13, padding:'4px 0' }}>
                  <span style={{ color:'#6b7280', minWidth:120 }}>— 사업자등록증</span>
                  <button onClick={()=>downloadFile(t.licensePath, t.licenseName || '사업자등록증', password, adminId)}
                    style={{ fontSize:12, color:'#2563eb', background:'none', border:'none', cursor:'pointer', padding:0, textDecoration:'underline' }}>
                    {t.licenseName || '사업자등록증'} 다운로드
                  </button>
                </div>
              )}
            </>)
          })()}
          <Info label="취소·교환·환불 정책 확인" value={(sel as any).billing?.refundPolicyConfirmed ? '확인함' : '-'} />
        </Section>
        <Section title="업로드 파일">
          {Array.isArray((sel as any).items) && (sel as any).items.length > 0 ? (
            <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
              <div style={{ fontSize:12, color:'#6b7280', fontWeight:700 }}>총 {(sel as any).items.length}개 파일</div>
              {((sel as any).items as any[]).map((fl, i) => (
                <div key={i} style={{ border:'1px solid #e5e7eb', borderRadius:10, padding:'12px 14px', background:'#fafafa' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:12, marginBottom:8 }}>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontSize:11, color:'#9ca3af', fontWeight:700, marginBottom:2, display:'flex', alignItems:'center', gap:6 }}>
                        파일 {i+1}
                        {fl.manualReview && <span style={{ background:'#dbeafe', color:'#1e40af', fontWeight:700, borderRadius:20, padding:'1px 8px', fontSize:10 }}>담당자 견적 요청</span>}
                        {fl.objectCount != null && fl.objectCount > 1 && <span style={{ background:'#fef3c7', color:'#92400e', fontWeight:700, borderRadius:20, padding:'1px 8px', fontSize:10 }}>개체 {fl.objectCount}개</span>}
                      </div>
                      <div style={{ fontSize:13, fontWeight:600, wordBreak:'break-all' }}>{fl.file_name || '-'}</div>
                    </div>
                    {fl.file_path && (
                      <button onClick={()=>downloadFile(fl.file_path, fl.file_name||'download', password, adminId)}
                        style={{ flexShrink:0, padding:'7px 14px', background:'#2563eb', color:'#fff', border:'none',
                          borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer' }}>
                        다운로드
                      </button>
                    )}
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:8, fontSize:12 }}>
                    <Info label="방식" value={METHODS[fl.method]?.label||fl.method||'-'} />
                    <Info label="소재" value={fl.material||'-'} />
                    <Info label="색상" value={fl.color||'-'} />
                    <Info label="품질" value={fl.quality||'-'} />
                    <Info label="수량" value={`${fl.qty||0}개`} />
                    <Info label="크기" value={(fl.size_x||fl.size_y||fl.size_z) ? `${fl.size_x||0}×${fl.size_y||0}×${fl.size_z||0}mm` : '-'} />
                    <Info label="부피" value={fl.vol ? `${fl.vol} cm³` : '-'} />
                    <Info label="예상가" value={fl.manualReview ? '담당자 견적' : (fl.price!=null ? krw(fl.price) : '-')} bold />
                  </div>
                  {fl.note && (
                    <div style={{ marginTop:8, paddingTop:8, borderTop:'1px solid #e5e7eb', fontSize:12, color:'#374151' }}>
                      <b style={{ color:'#6b7280' }}>요청:</b> {fl.note}
                    </div>
                  )}
                  {Array.isArray(fl.warnings) && fl.warnings.length > 0 && (
                    <div style={{ marginTop:8, padding:'8px 12px', background:'#fffbeb', border:'1px solid #fde68a', borderRadius:8 }}>
                      <div style={{ fontSize:11, color:'#92400e', fontWeight:700, marginBottom:4 }}>출력성 경고</div>
                      <div style={{ fontSize:11.5, color:'#b45309', lineHeight:1.5 }}>
                        {fl.warnings.map((w:string)=>({mesh:'메시 이상(구멍·뒤집힌 면)',thin:'얇은 벽 가능성'} as any)[w] || w).join(' · ')}
                      </div>
                    </div>
                  )}
                  {fl.orient && (
                    <div style={{ marginTop:8, padding:'8px 12px', background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:8 }}>
                      <div style={{ fontSize:11, color:'#1e40af', fontWeight:700, marginBottom:4 }}>권장 배치 (참고)</div>
                      <div style={{ fontSize:11.5, color:'#1e40af', lineHeight:1.5 }}>
                        {(fl.method === 'SLA')
                          ? <>SLA: <b>{fl.orient.slaLabel}</b> — 큰 하향면 {fl.orient.slaFlat}% · 오버행 {fl.orient.slaOver}%</>
                          : <>FDM: <b>{fl.orient.fdmLabel}</b> — 예상 오버행 {fl.orient.fdmOver}%</>}
                      </div>
                      <div style={{ fontSize:10.5, color:'#6b7280', marginTop:3 }}>후보 배치 비교 기반 근사 추정치입니다. 최종 배치는 슬라이서에서 확인하세요.</div>
                    </div>
                  )}
                  {fl.file_path && <AdminSTLViewer path={fl.file_path} password={password} adminId={adminId} />}
                  {(fl.calc || (fl.price != null && !fl.manualReview)) && <CalcDetail fl={fl} />}
                </div>
              ))}
            </div>
          ) : (
            <>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:12 }}>
                <div style={{ flex:1 }}><Info label="파일명" value={sel.file_name||'-'} /></div>
                {sel.file_path && (
                  <button onClick={()=>downloadFile(sel.file_path!, sel.file_name||'download', password, adminId)}
                    style={{ flexShrink:0, display:'inline-flex', alignItems:'center', gap:6,
                      padding:'7px 14px', background:'#2563eb', color:'#fff', border:'none',
                      borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer' }}>
                    다운로드
                  </button>
                )}
              </div>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:10, marginTop:8 }}>
                <Info label="X (가로)" value={(sel as any).size_x ? `${(sel as any).size_x} mm` : '-'} />
                <Info label="Y (세로)" value={(sel as any).size_y ? `${(sel as any).size_y} mm` : '-'} />
                <Info label="Z (높이)" value={(sel as any).size_z ? `${(sel as any).size_z} mm` : '-'} />
                <Info label="부피"     value={sel.vol_cm3 ? `${sel.vol_cm3} cm³` : '-'} />
              </div>
              {sel.file_path && <AdminSTLViewer path={sel.file_path} password={password} adminId={adminId} />}
            </>
          )}
        </Section>
      </div>

      <Section title="출력 사양 (대표)" style={{ marginBottom:12 }}>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:12 }}>
          <Info label="방식"     value={METHODS[sel.method]?.label||sel.method} />
          <Info label="소재"     value={sel.material} />
          <Info label="색상"     value={sel.color} />
          <Info label="품질"     value={sel.quality} />
          <Info label="수량"     value={`${sel.qty}개`} />
          <Info label="자동 견적가(합계)" value={krw(sel.auto_price)||'-'} bold />
        </div>
        {(() => {
          const ship = computeShipFeeFromItems((sel as any).items, shipTiers, Number(freeThreshold) || 0, sel.auto_price)
          const b = ship.noItems
            ? priceBreakdown(sel.auto_price)
            : priceBreakdown(sel.auto_price, ship.shipUnknown ? 0 : (ship.shipFee ?? 0))
          const shipText = ship.noItems ? krw(b.shipping)
            : ship.shipUnknown ? '담당자 확정'
            : ship.freeShip ? '무료'
            : krw(b.shipping)
          const shipLabel = (!ship.noItems && !ship.shipUnknown && ship.totalWeightKg > 0)
            ? `배송비 (약 ${ship.totalWeightKg.toFixed(1)}kg)` : '배송비'
          return (
          <div style={{ marginTop:10, paddingTop:10, borderTop:'1px solid #e5e7eb', display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:10 }}>
            <Info label="공급가" value={krw(b.supply)} />
            <Info label="부가세(10%)" value={krw(b.vat)} />
            <Info label={shipLabel} value={shipText} />
            <Info label="합계(VAT·배송 포함)" value={ship.shipUnknown ? `${krw(b.total)}+배송` : krw(b.total)} bold />
          </div>
        )})()}
        {sel.note && (
          <div style={{ marginTop:12, paddingTop:12, borderTop:'1px solid #e5e7eb' }}>
            <Info label="고객 요청 사항" value={sel.note} />
          </div>
        )}
      </Section>

      {sel.status === 'pending' ? (
        <Section title="관리자 결정">
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12, marginBottom:12 }}>
            <div style={S.grp}>
              <label style={S.lbl}>확정 금액 (원) — 비워두면 자동 견적가 사용</label>
              <input type="text" value={aForm.price} onChange={e=>setAForm(p=>({...p,price:e.target.value}))}
                placeholder={krw(sel.auto_price)||''} style={S.inp} />
            </div>
            <div style={S.grp}>
              <label style={S.lbl}>확정 납기</label>
              <input type="text" value={aForm.days} onChange={e=>setAForm(p=>({...p,days:e.target.value}))}
                placeholder={calcDays(sel.method, sel.qty)} style={S.inp} />
            </div>
            <div style={{ ...S.grp, gridColumn:'1/-1' }}>
              <label style={S.lbl}>관리자 메모 (고객에게 이메일로 전달됩니다)</label>
              <textarea value={aForm.note} onChange={e=>setAForm(p=>({...p,note:e.target.value}))}
                placeholder="출력 가능 여부, 특이사항, 고객 안내 내용..."
                style={{ ...S.inp, minHeight:80, resize:'vertical' }} />
            </div>
          </div>
          <div style={{ display:'flex', justifyContent:'flex-end', alignItems:'center', gap:14, flexWrap:'wrap' }}>
            <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, color:'#374151', cursor:'pointer', userSelect:'none' }}>
              <input type="checkbox" checked={sendApproveEmail}
                onChange={e=>setSendApproveEmail(e.target.checked)}
                style={{ width:16, height:16, cursor:'pointer' }} />
              안내 메일 발송
            </label>
            <button style={{ ...S.btn, background:'#fff', color:'#dc2626', border:'1.5px solid #fca5a5' }}
              onClick={()=>decide('rejected')} disabled={loading}>거절</button>
            <button style={{ ...S.btn, background:'#16a34a', color:'#fff' }}
              onClick={()=>decide('approved')} disabled={loading}>
              {loading ? '처리 중...' : (sendApproveEmail ? '승인 및 이메일 발송' : '승인 (메일 미발송)')}
            </button>
          </div>
        </Section>
      ) : (
        <Section title="처리 결과">
          {(sel as any).final_price && <Info label="확정 금액" value={krw((sel as any).final_price)} bold />}
          {(sel as any).final_days  && <Info label="확정 납기" value={(sel as any).final_days} />}
          {(sel as any).admin_note  && <Info label="관리자 메모" value={(sel as any).admin_note} />}
          {sel.status === 'shipped' && (
            <div style={{ marginTop:12, paddingTop:12, borderTop:'1px solid #e5e7eb' }}>
              <div style={{ display:'grid', gridTemplateColumns:'1fr 2fr', gap:12 }}>
                <Info label="배송사"  value={(sel as any).shipping_company || '-'} />
                <Info label="송장번호" value={(sel as any).tracking_number || '-'} bold />
              </div>
            </div>
          )}
          {sel.status === 'issue_reported' && (
            <div style={{ marginTop:12, paddingTop:12, borderTop:'1px solid #e5e7eb' }}>
              <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6b7280', marginBottom:6 }}>문제 상황 내용</label>
              <textarea defaultValue={(sel as any).issue_note || ''} id={`issue-note-${sel.id}`}
                placeholder="발생한 문제 상황을 상세히 입력하세요..."
                style={{ width:'100%', padding:'10px 12px', border:'1.5px solid #d1d5db', borderRadius:8, fontSize:13, minHeight:100, resize:'vertical', fontFamily:'inherit' }} />
              <button onClick={async () => {
                const textarea = document.getElementById(`issue-note-${sel.id}`) as HTMLTextAreaElement
                const issueNote = textarea.value.trim()
                if (!issueNote) { alert('문제 상황 내용을 입력하세요'); return }
                if (!confirm('저장하시겠습니까?')) return
                try {
                  const res = await fetch(`/api/quotes/${sel.id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type':'application/json', 'x-admin-password': password, 'x-admin-id': adminId },
                    body: JSON.stringify({ action: 'update_issue', issue_note: issueNote })
                  })
                  const json = await res.json()
                  if (!json.ok) throw new Error(json.error)
                  alert('저장되었습니다.'); refresh()
                } catch(e:any) { alert('오류: '+e.message) }
              }}
                style={{ marginTop:8, padding:'8px 16px', background:'#dc2626', color:'#fff', border:'none', borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer' }}>
                문제 상황 저장
              </button>
            </div>
          )}
        </Section>
      )}
    </div>
  )

  // ── 목록 화면 ──
  return (
    <div style={S.wrap}>
      <div style={{ marginBottom:20 }}>
        <h1 style={{ fontSize:20, fontWeight:700, marginBottom:16 }}>견적 관리 대시보드</h1>
        <div style={{ display:'flex', gap:8, marginBottom:16, borderBottom:'2px solid #e5e7eb' }}>
          <button onClick={()=>setTab('quotes')} style={{
            padding:'10px 20px', background:'none', border:'none',
            borderBottom: tab==='quotes'?'3px solid #2563eb':'3px solid transparent',
            color: tab==='quotes'?'#2563eb':'#6b7280', fontSize:14, fontWeight:700, cursor:'pointer'
          }}>견적 목록</button>
          <button onClick={()=>{ setTab('settings'); if(!editSettings) loadSettings() }} style={{
            padding:'10px 20px', background:'none', border:'none',
            borderBottom: tab==='settings'?'3px solid #2563eb':'3px solid transparent',
            color: tab==='settings'?'#2563eb':'#6b7280', fontSize:14, fontWeight:700, cursor:'pointer'
          }}>견적 옵션 설정</button>
        </div>
      </div>

      {/* ── 견적 목록 탭 ── */}
      {tab === 'quotes' && (
        <>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:20 }}>
            <div style={{ fontSize:13, color:'#6b7280' }}>
              전체 {activeQuotes.length}건 &nbsp;·&nbsp;
              <span style={{ color:'#d97706', fontWeight:600 }}>검토 중 {counts.pending}건</span> &nbsp;·&nbsp;
              <span style={{ color:'#16a34a', fontWeight:600 }}>승인 {counts.approved}건</span> &nbsp;·&nbsp;
              거절 {counts.rejected}건 &nbsp;·&nbsp;
              <span style={{ color:'#dc2626', fontWeight:600 }}>삭제 {counts.deleted}건</span>
            </div>
            <button style={S.sBtn} onClick={refresh}>↻ 새로고침</button>
          </div>

          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:12, marginBottom:16, flexWrap:'wrap' }}>
            <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap' }}>
              <select value={filter} onChange={e=>{ setFilter(e.target.value as typeof filter); setVisibleCount(30) }}
                style={{ padding:'9px 14px', border:'1.5px solid #d1d5db', borderRadius:10, fontSize:14, fontWeight:600,
                  background:'#fff', cursor:'pointer', minWidth:150, color: filter==='deleted'?'#dc2626':'#1a1a1a' }}>
                <option value="all">전체 ({counts.all})</option>
                <option value="pending">검토중 ({counts.pending})</option>
                <option value="approved">승인됨 ({counts.approved})</option>
                <option value="rejected">거절됨 ({counts.rejected})</option>
                <option value="shipped">완료 ({counts.shipped})</option>
                <option value="as">A/S ({counts.as})</option>
                <option value="deleted">삭제 ({counts.deleted})</option>
              </select>
              <input value={search} onChange={e=>{ setSearch(e.target.value); setVisibleCount(30) }}
                placeholder="견적번호·이름·이메일·업체·연락처·확인번호 검색"
                style={{ padding:'9px 12px', border:'1.5px solid #d1d5db', borderRadius:10, fontSize:13, minWidth:220 }} />
            </div>
            {filter !== 'deleted' && (
              <button onClick={bulkDelete} disabled={loading || selectedIds.length===0}
                style={{
                  padding:'8px 16px', borderRadius:8, fontSize:13, fontWeight:600,
                  cursor: selectedIds.length===0 ? 'not-allowed' : 'pointer',
                  border:'1.5px solid #fca5a5',
                  background: selectedIds.length===0 ? '#fafafa' : '#fef2f2',
                  color: selectedIds.length===0 ? '#9ca3af' : '#dc2626',
                }}>
                선택 삭제{selectedIds.length>0 ? ` (${selectedIds.length})` : ''}
              </button>
            )}
          </div>

          <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
            {searched.length === 0 && (
              <div style={{ textAlign:'center', padding:'40px 0', color:'#9ca3af' }}>
                {kw ? '검색 결과가 없습니다' : (filter==='deleted' ? '삭제된 견적이 없습니다' : '견적 요청이 없습니다')}
              </div>
            )}

            {/* 활성 견적 — 좌측 체크박스 선택, 클릭=상세 */}
            {filter !== 'deleted' && pageItems.map(q => {
              const checked = selectedIds.includes(q.id)
              return (
                <div key={q.id} style={{
                  display:'flex', alignItems:'center', gap:10, padding:'14px 16px',
                  background: checked ? '#eff6ff' : '#fff',
                  border:`1px solid ${checked ? '#93c5fd' : '#e5e7eb'}`, borderRadius:12, transition:'all .15s',
                }}>
                  <input type="checkbox" checked={checked} onChange={()=>toggleSelect(q.id)}
                    style={{ width:17, height:17, cursor:'pointer', accentColor:'#2563eb', flexShrink:0 }} />
                  <div onClick={()=>{ setSel(q); setAForm({price:'',days:'',note:''}); setSendApproveEmail(true); setSendStageEmail(true); setCommentDraft(''); setShowIssueForm(false) }}
                    style={{ flex:1, minWidth:0, display:'flex', alignItems:'center', gap:12, cursor:'pointer' }}>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:3 }}>
                        <span style={{ fontWeight:700, fontSize:14 }}>{q.quote_no}</span>
                        <span style={{ padding:'2px 10px', borderRadius:20, fontSize:11, fontWeight:600, ...BADGE[q.status] }}>
                          {BADGE_LABEL[q.status]}
                        </span>
                        <span style={{ padding:'2px 8px', borderRadius:20, fontSize:10, fontWeight:600,
                          ...(q.marketing_consent
                            ? { background:'#f0fdf4', color:'#15803d', border:'1px solid #86efac' }
                            : { background:'#f3f4f6', color:'#9ca3af', border:'1px solid #e5e7eb' }) }}>
                          마케팅 {q.marketing_consent ? '동의' : '미동의'}
                        </span>
                        <span style={{ fontSize:11, color:'#9ca3af' }}>{new Date(q.created_at).toLocaleString('ko-KR')}</span>
                      </div>
                      <div style={{ fontSize:13, color:'#6b7280', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {q.name} ({q.company||'개인'}) &nbsp;·&nbsp; {q.file_name} &nbsp;·&nbsp; {METHODS[q.method]?.label||q.method} &nbsp;·&nbsp; {q.qty}개
                      </div>
                    </div>
                    <div style={{ textAlign:'right', flexShrink:0 }}>
                      <div style={{ fontSize:15, fontWeight:700 }}>{krw(q.final_price||q.auto_price)}</div>
                    </div>
                    <span style={{ color:'#9ca3af', fontSize:18 }}>›</span>
                  </div>
                </div>
              )
            })}

            {/* 삭제된 견적 — 요약·읽기전용·파일 제외 */}
            {filter === 'deleted' && pageItems.map(q => (
              <div key={q.id} style={{ padding:'12px 16px', background:'#fafafa', border:'1px solid #e5e7eb', borderRadius:12 }}>
                <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:4, flexWrap:'wrap' }}>
                  <span style={{ fontWeight:700, fontSize:14, color:'#6b7280' }}>{q.quote_no}</span>
                  <span style={{ padding:'2px 10px', borderRadius:20, fontSize:11, fontWeight:600, ...BADGE[q.status] }}>
                    {BADGE_LABEL[q.status]}
                  </span>
                  <span style={{ padding:'2px 8px', borderRadius:20, fontSize:11, fontWeight:600, background:'#fef2f2', color:'#dc2626', border:'1px solid #fca5a5' }}>삭제됨</span>
                </div>
                <div style={{ fontSize:13, color:'#374151', marginBottom:3 }}>
                  {q.name} ({q.company||'개인'}) &nbsp;·&nbsp; {METHODS[q.method]?.label||q.method} / {q.material} / {q.color} &nbsp;·&nbsp; {q.qty}개 &nbsp;·&nbsp; {krw(q.final_price||q.auto_price)}
                </div>
                <div style={{ fontSize:11, color:'#9ca3af' }}>
                  접수 {fmtStageTime(q.created_at)} &nbsp;·&nbsp; 삭제 {fmtStageTime(q.deleted_at)} &nbsp;·&nbsp; 파일 제거됨
                </div>
                {q.admin_note && <div style={{ fontSize:11, color:'#b45309', marginTop:3 }}>사유: {q.admin_note}</div>}
              </div>
            ))}

            {searched.length > visibleCount && (
              <button onClick={()=>setVisibleCount(v=>v+30)}
                style={{ marginTop:6, padding:'10px 0', borderRadius:10, border:'1.5px solid #d1d5db', background:'#fff',
                  fontSize:13, fontWeight:600, cursor:'pointer', color:'#374151' }}>
                더 보기 ({searched.length - visibleCount}건 남음)
              </button>
            )}
          </div>
        </>
      )}

      {/* ── 설정 탭 ── */}
      {tab === 'settings' && (
        <div>
          {!editSettings ? (
            <div style={{ textAlign:'center', padding:'60px 0', color:'#9ca3af' }}>설정을 불러오는 중...</div>
          ) : (
            <>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8 }}>
                <div>
                  <h2 style={{ fontSize:18, fontWeight:700, margin:0 }}>출력 방식별 옵션 설정</h2>
                  <p style={{ fontSize:13, color:'#6b7280', marginTop:4 }}>
                    소재별 단가계수·밀도·색상, 품질별 보정값을 직접 추가/삭제합니다.
                  </p>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                  <span style={{ fontSize:12, fontWeight:700, padding:'5px 12px', borderRadius:20,
                    background: settingsDirty ? '#fef3c7' : '#dcfce7',
                    color: settingsDirty ? '#92400e' : '#15803d',
                    border: `1px solid ${settingsDirty ? '#fcd34d' : '#86efac'}` }}>
                    {settingsDirty ? '● 저장되지 않은 변경 있음' : '✓ 모든 변경 저장됨'}
                  </span>
                  <button onClick={saveSettings} disabled={savingSettings || !settingsDirty} style={{
                    padding:'10px 24px', background: (savingSettings || !settingsDirty)?'#9ca3af':'#2563eb', color:'#fff',
                    border:'none', borderRadius:8, fontSize:14, fontWeight:600, cursor: savingSettings?'wait':(!settingsDirty?'default':'pointer')
                  }}>
                    {savingSettings ? '저장 중...' : '저장'}
                  </button>
                </div>
              </div>

              <div style={{ background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:8, padding:'10px 14px', marginBottom:20, fontSize:13, color:'#1e40af' }}>
                ℹ저장 즉시 고객 견적 페이지에 반영됩니다. 비활성화된 방식은 고객에게 표시되지 않습니다.
              </div>

              {/* 무게 구간별 배송비 */}
              <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:12, padding:18, marginBottom:12 }}>
                <div style={{ fontSize:15, fontWeight:700, marginBottom:4 }}>배송비 (무게 구간별)</div>
                <p style={{ fontSize:12, color:'#6b7280', margin:'0 0 12px' }}>
                  견적 시 산출된 출력물 무게(여러 파일이면 합산)로 아래 구간의 배송비가 자동 적용됩니다. 담당자 견적 등 무게를 알 수 없는 건은 &quot;담당자 확정&quot;으로 비워집니다. 상한이 <b>0</b>인 구간은 그 위 무게 전체(초과)에 적용됩니다.
                </p>
                <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                  {shipTiers.map((t, i) => (
                    <div key={i} style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                      <span style={{ fontSize:12, color:'#6b7280', width:44 }}>{i===0?'~':'초과~'}</span>
                      <input type="number" step="0.1" min={0} value={t.maxKg}
                        onChange={e => { const v=parseFloat(e.target.value)||0; setShipTiers(prev=>prev.map((x,idx)=>idx===i?{...x,maxKg:v}:x)); setSettingsDirty(true) }}
                        style={{ width:80, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>kg 이하</span>
                      <span style={{ fontSize:12, color:'#9ca3af' }}>→</span>
                      <input type="number" step="100" min={0} value={t.fee}
                        onChange={e => { const v=parseInt(e.target.value)||0; setShipTiers(prev=>prev.map((x,idx)=>idx===i?{...x,fee:v}:x)); setSettingsDirty(true) }}
                        style={{ width:100, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>원</span>
                      <button onClick={() => { setShipTiers(prev=>prev.filter((_,idx)=>idx!==i)); setSettingsDirty(true) }}
                        title="구간 삭제" style={{ marginLeft:'auto', width:26, height:26, borderRadius:6, border:'1px solid #fecaca', background:'#fff', color:'#dc2626', cursor:'pointer', fontSize:14 }}>×</button>
                    </div>
                  ))}
                </div>
                <button onClick={() => { setShipTiers(prev=>[...prev, { maxKg:0, fee:0 }]); setSettingsDirty(true) }}
                  style={{ marginTop:10, padding:'7px 14px', background:'#f3f4f6', border:'1px solid #d1d5db', borderRadius:8, fontSize:12, fontWeight:600, cursor:'pointer' }}>
                  + 구간 추가
                </button>
                <div style={{ marginTop:16, paddingTop:14, borderTop:'1px solid #e5e7eb' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                    <span style={{ fontSize:13, fontWeight:700, color:'#1e40af' }}>무료배송 기준</span>
                    <span style={{ fontSize:12, color:'#374151' }}>공급가</span>
                    <input type="number" step="1000" min={0} value={freeThreshold}
                      onChange={e => { setFreeThreshold(parseInt(e.target.value) || 0); setSettingsDirty(true) }}
                      style={{ width:120, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                    <span style={{ fontSize:12, color:'#374151' }}>원 이상이면 배송비 무료</span>
                  </div>
                  <p style={{ fontSize:11, color:'#6b7280', margin:'8px 0 0' }}>
                    배송비를 제외한 공급가(VAT 별도)가 이 금액 이상이면 배송비가 0원이 됩니다. 0으로 두면 무료배송을 적용하지 않습니다.
                  </p>
                </div>
              </div>

              {/* 메시 이상(구멍·뒤집힌 면) 감지 오차 설정 */}
              <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:12, padding:18, marginBottom:12 }}>
                <div style={{ fontSize:15, fontWeight:700, marginBottom:4 }}>메시 이상(구멍·뒤집힌 면) 감지 오차</div>
                <p style={{ fontSize:12, color:'#6b7280', margin:'0 0 12px' }}>
                  업로드된 3D 모델 파일에서 &quot;메시 이상&quot;을 판단하는 민감도입니다. 실제로는 정상인 파일이 오류로 잡히거나,
                  반대로 실제 문제가 있는 파일이 잡히지 않는 경우 아래 값을 조정해보세요. 저장 즉시 새로 업로드하는 파일부터 적용됩니다
                  (이미 접수된 견적의 판정 결과는 바뀌지 않습니다).
                </p>
                <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
                  <div>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af', width:150 }}>정점 병합 오차 범위</span>
                      <input type="number" step="0.001" min={0.0001} value={meshCfg.vertexMergeMm}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, vertexMergeMm: parseFloat(e.target.value) || 0 })); setSettingsDirty(true) }}
                        style={{ width:100, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>mm</span>
                    </div>
                    <p style={{ fontSize:11, color:'#6b7280', margin:'6px 0 0' }}>
                      좌표 차이가 이 값 이내인 두 점은 &quot;같은 점&quot;으로 취급합니다. <b>값을 높이면</b> 익스포터가 남긴 미세한
                      오차로 인한 오탐은 줄지만, 서로 다른 두 지점이 실수로 하나로 합쳐져 새로운 오탐이 생기거나 실제 결함을
                      놓칠 수 있습니다(정교한 디테일이 많은 모델일수록 영향이 큼). <b>값을 낮추면</b> 반대로 더 엄격해집니다.
                      기본값은 0.01mm입니다.
                    </p>
                  </div>
                  <div>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af', width:150 }}>이상 변 임계값</span>
                      <input type="number" step="1" min={0} value={meshCfg.anomalyThreshold}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, anomalyThreshold: parseInt(e.target.value) || 0 })); setSettingsDirty(true) }}
                        style={{ width:100, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>개 초과 시 이상으로 판정</span>
                    </div>
                    <p style={{ fontSize:11, color:'#6b7280', margin:'6px 0 0' }}>
                      위 병합 오차로 인해 생기는 사소한 경계 오차(보통 1~2개)는 무시하고, 이 값을 초과하는 이상이 감지될 때만
                      실제 결함으로 판정합니다. 너무 높이면 작은 구멍 같은 실제 결함을 놓칠 수 있습니다. 기본값은 2입니다.
                    </p>
                  </div>
                  <div style={{ borderTop:'1px dashed #e5e7eb', paddingTop:14 }}>
                    <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', marginBottom:8 }}>
                      <input type="checkbox" checked={meshCfg.junkEnabled}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, junkEnabled: e.target.checked })); setSettingsDirty(true) }}
                        style={{ width:16, height:16, cursor:'pointer' }} />
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af' }}>미세 부스러기(떨어진 작은 조각) 감지 사용</span>
                    </label>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginBottom:8, opacity: meshCfg.junkEnabled ? 1 : 0.45 }}>
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af', width:150 }}>삼각형 비율 임계</span>
                      <input type="number" step="0.1" min={0.01} disabled={!meshCfg.junkEnabled} value={meshCfg.junkTriPct}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, junkTriPct: parseFloat(e.target.value) || 0 })); setSettingsDirty(true) }}
                        style={{ width:100, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>% 미만</span>
                    </div>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', opacity: meshCfg.junkEnabled ? 1 : 0.45 }}>
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af', width:150 }}>크기 비율 임계</span>
                      <input type="number" step="0.5" min={0.1} disabled={!meshCfg.junkEnabled} value={meshCfg.junkSizePct}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, junkSizePct: parseFloat(e.target.value) || 0 })); setSettingsDirty(true) }}
                        style={{ width:100, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>% 미만</span>
                    </div>
                    <p style={{ fontSize:11, color:'#6b7280', margin:'6px 0 0' }}>
                      전체 삼각형 수 대비 <b>삼각형 비율</b> 미만 &quot;이고&quot; 가장 큰 덩어리 대비 <b>크기 비율</b> 미만인 분리 조각을
                      미세 부스러기로 보고 고객에게 번호로 안내합니다(자동 견적은 그대로 진행). <b>값을 키우면</b> 더 큰 조각까지
                      부스러기로 잡습니다. 기본값은 삼각형 1% · 크기 5%입니다.
                    </p>
                  </div>
                  <div style={{ borderTop:'1px dashed #e5e7eb', paddingTop:14 }}>
                    <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', marginBottom:8 }}>
                      <input type="checkbox" checked={meshCfg.overlapEnabled}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, overlapEnabled: e.target.checked })); setSettingsDirty(true) }}
                        style={{ width:16, height:16, cursor:'pointer' }} />
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af' }}>서피스 겹침(면 교차) 감지 사용</span>
                    </label>
                    <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', marginBottom:8 }}>
                      <input type="checkbox" checked={meshCfg.gapEnabled}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, gapEnabled: e.target.checked })); setSettingsDirty(true) }}
                        style={{ width:16, height:16, cursor:'pointer' }} />
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af' }}>좁은 간격(출력 간섭) 감지 사용</span>
                    </label>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', opacity: meshCfg.gapEnabled ? 1 : 0.45 }}>
                      <span style={{ fontSize:13, fontWeight:700, color:'#1e40af', width:150 }}>최소 간격</span>
                      <input type="number" step="0.1" min={0.1} disabled={!meshCfg.gapEnabled} value={meshCfg.gapMinMm}
                        onChange={e => { setMeshCfg(prev => ({ ...prev, gapMinMm: parseFloat(e.target.value) || 0 })); setSettingsDirty(true) }}
                        style={{ width:100, padding:'8px 10px', border:'1px solid #d1d5db', borderRadius:8, fontSize:14, fontWeight:700, textAlign:'center' as const }} />
                      <span style={{ fontSize:12, color:'#374151' }}>mm 미만이면 간섭으로 표시</span>
                    </div>
                    <p style={{ fontSize:11, color:'#6b7280', margin:'6px 0 0' }}>
                      서로 마주 보는 두 면 사이 거리가 이 값보다 좁으면 &quot;출력 시 붙어버릴 수 있는 간섭&quot;으로 고객에게 번호로 안내합니다
                      (자동 견적은 그대로 진행). 겹침·간격 감지는 참고용 근사이며, 대용량 메시(약 12만 삼각형 초과)에서는 성능상 생략됩니다. 기본값은 0.8mm입니다.
                    </p>
                  </div>
                  <button onClick={() => { setMeshCfg({ ...DEFAULT_MESH_CHECK }); setSettingsDirty(true) }}
                    style={{ alignSelf:'flex-start', padding:'7px 14px', background:'#f3f4f6', border:'1px solid #d1d5db', borderRadius:8, fontSize:12, fontWeight:600, cursor:'pointer' }}>
                    기본값으로 되돌리기
                  </button>
                </div>
              </div>

              {(['FDM','SLA','SLS','MJF'] as const).map(method => (
                <MethodSettingCard
                  key={method}
                  method={method}
                  cfg={editSettings[method]}
                  onChange={updateMethodCfg}
                />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function Section({ title, children, style }: { title:string; children:React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ background:'#f9fafb', borderRadius:12, padding:18, marginBottom:12, ...style }}>
      <div style={{ fontSize:11, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.5px', marginBottom:12 }}>{title}</div>
      {children}
    </div>
  )
}

function Info({ label, value, bold }: { label:string; value:string; bold?: boolean }) {
  return (
    <div style={{ marginBottom:8 }}>
      <div style={{ fontSize:11, color:'#9ca3af', marginBottom:2 }}>{label}</div>
      <div style={{ fontSize:14, fontWeight: bold?700:500 }}>{value}</div>
    </div>
  )
}
