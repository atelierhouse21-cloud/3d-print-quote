'use client'
import { useState, useRef, useEffect } from 'react'
  import * as THREE from 'three'
import { parseStlToTriangleSoup } from '@/lib/stl'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { METHODS, calcDays, krw, calcPriceV2, calcPriceFDM, normalizeSettings, defaultSettings, defaultMethodCfg, RETENTION_MONTHS, priceBreakdown, SHIPPING_FEE, shippingForWeight, normalizeShippingTiers, freeShipThreshold, DEFAULT_MESH_CHECK, normalizeMeshCheck } from '@/lib/constants'
import { detectProximityIssues } from '@/lib/mesh-proximity'
import type { PrintOptions, MethodCfg, MaterialCfg, QualityCfg, ShippingTier, MeshCheckCfg } from '@/lib/constants'
import { parseStepToTriangleSoup } from '@/lib/occt'

// 업로드 허용 3D 모델 확장자 — STL(메시) + STEP/STP(CAD 솔리드, occt-import-js로 삼각형화)
const MODEL_EXTS = ['stl', 'stp', 'step']
function modelExtOf(fileName: string): string {
  return fileName.split('.').pop()?.toLowerCase() || ''
}

// ── 모바일(세로 화면) 감지 훅 ─────────────────────────
// 화면 폭이 좁아지면 가로 배치를 세로(1열)로 자동 전환한다.
function useIsMobile(breakpoint = 640) {
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < breakpoint)
    check()
    window.addEventListener('resize', check)
    window.addEventListener('orientationchange', check)
    return () => {
      window.removeEventListener('resize', check)
      window.removeEventListener('orientationchange', check)
    }
  }, [breakpoint])
  return isMobile
}

// ── STL 파서 ──────────────────────────────────────────
function calcVolume(v: Float32Array): number {
  let vol = 0
  for (let i = 0; i < v.length; i += 9)
    vol += (v[i]*(v[i+4]*v[i+8]-v[i+7]*v[i+5]) - v[i+1]*(v[i+3]*v[i+8]-v[i+6]*v[i+5]) + v[i+2]*(v[i+3]*v[i+7]-v[i+6]*v[i+4])) / 6
  return parseFloat((Math.abs(vol)/1000).toFixed(2))
}
// 표면적(cm²) — 삼각형 넓이의 합. 입력 좌표는 mm 기준이라 mm²→cm²(÷100)
function calcSurfaceArea(v: Float32Array): number {
  let area = 0
  for (let i = 0; i < v.length; i += 9) {
    const ax=v[i+3]-v[i], ay=v[i+4]-v[i+1], az=v[i+5]-v[i+2]
    const bx=v[i+6]-v[i], by=v[i+7]-v[i+1], bz=v[i+8]-v[i+2]
    const cx=ay*bz-az*by, cy=az*bx-ax*bz, cz=ax*by-ay*bx
    area += Math.sqrt(cx*cx+cy*cy+cz*cz) / 2
  }
  return parseFloat((area/100).toFixed(2))
}
function calcBBox(v: Float32Array) {
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity
  for (let i = 0; i < v.length; i+=3) {
    if(v[i]<x0)x0=v[i]; if(v[i]>x1)x1=v[i]
    if(v[i+1]<y0)y0=v[i+1]; if(v[i+1]>y1)y1=v[i+1]
    if(v[i+2]<z0)z0=v[i+2]; if(v[i+2]>z1)z1=v[i+2]
  }
  return { x:parseFloat((x1-x0).toFixed(1)), y:parseFloat((y1-y0).toFixed(1)), z:parseFloat((z1-z0).toFixed(1)), cx:(x0+x1)/2, cy:(y0+y1)/2, cz:(z0+z1)/2 }
}

// 같은 평면/매끈한 곡면이 한 덩어리처럼 보이도록, 정점별 평균 법선(스무스 셰이딩) 계산
// 표시(미리보기)용으로 삼각형 수를 줄임 — 견적 계산(부피/크기/개체수)은 원본을 그대로 사용
function decimateForRender(v: Float32Array, maxTris: number): Float32Array {
  const tri = v.length / 9
  if (tri <= maxTris) return v
  const stride = Math.ceil(tri / maxTris)
  const keep = Math.ceil(tri / stride)
  const out = new Float32Array(keep * 9)
  let w = 0
  for (let t = 0; t < tri; t += stride) {
    const i = t * 9
    out.set(v.subarray(i, i + 9), w); w += 9
  }
  return w === out.length ? out : out.subarray(0, w)
}

function computeSmoothNormals(v: Float32Array): Float32Array {
  const keyOf = (i: number) => `${Math.round(v[i]*1000)},${Math.round(v[i+1]*1000)},${Math.round(v[i+2]*1000)}`
  const map = new Map<string, [number, number, number]>()
  for (let i = 0; i < v.length; i += 9) {
    const ax=v[i+3]-v[i], ay=v[i+4]-v[i+1], az=v[i+5]-v[i+2]
    const bx=v[i+6]-v[i], by=v[i+7]-v[i+1], bz=v[i+8]-v[i+2]
    const fnx=ay*bz-az*by, fny=az*bx-ax*bz, fnz=ax*by-ay*bx  // 면적 가중 법선
    for (const j of [i, i+3, i+6]) {
      const k = keyOf(j); const cur = map.get(k)
      if (cur) { cur[0]+=fnx; cur[1]+=fny; cur[2]+=fnz } else map.set(k, [fnx, fny, fnz])
    }
  }
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i += 3) {
    const a = map.get(keyOf(i))!
    const l = Math.sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2]) || 1
    out[i]=a[0]/l; out[i+1]=a[1]/l; out[i+2]=a[2]/l
  }
  return out
}

// STL/STEP 내 서로 떨어진 개체(연결 요소) 수 — union-find
// 테셀레이션 이음새·미세 float 오차로 같은 모델이 여러 덩어리로 쪼개져 보이는 것을 막기 위해,
// (1) 정점을 TOL(mm) 허용오차로 격자 스냅해 "근접 정점 용접" 후 묶고,
// (2) 전체 대비 삼각형·크기 비율이 모두 극히 작은 "자투리 셸"은 개체 수에서 제외한다.
function countObjects(v: Float32Array): number {
  const TOL = 0.05              // 정점 용접 허용오차(mm): 이보다 가까운 정점은 같은 점으로 간주
  const JUNK_TRI_RATIO = 0.01   // 전체 삼각형의 1% 미만이고
  const JUNK_SIZE_RATIO = 0.05  // 최대 덩어리 크기의 5% 미만이면 자투리로 보고 무시(둘 다 만족 시)
  const q = 1 / TOL
  const id = new Map<string, number>(); let next = 0
  const getId = (i: number) => {
    const k = `${Math.round(v[i]*q)},${Math.round(v[i+1]*q)},${Math.round(v[i+2]*q)}`
    let x = id.get(k); if (x === undefined) { x = next++; id.set(k, x) } return x
  }
  const triCount = Math.floor(v.length / 9)
  if (triCount === 0) return 0
  const triVid: [number, number, number][] = new Array(triCount)
  for (let t = 0; t < triCount; t++) { const i = t*9; triVid[t] = [getId(i), getId(i+3), getId(i+6)] }
  const parent = new Array(next); for (let i = 0; i < next; i++) parent[i] = i
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const union = (a: number, b: number) => { const ra=find(a), rb=find(b); if (ra!==rb) parent[ra]=rb }
  for (const t of triVid) { union(t[0], t[1]); union(t[1], t[2]) }

  // 덩어리(연결 요소)별 삼각형 수 + 경계상자 집계
  type Agg = { tris:number; minx:number;miny:number;minz:number; maxx:number;maxy:number;maxz:number }
  const comp = new Map<number, Agg>()
  for (let t = 0; t < triCount; t++) {
    const r = find(triVid[t][0])
    let a = comp.get(r)
    if (!a) { a = { tris:0, minx:Infinity,miny:Infinity,minz:Infinity, maxx:-Infinity,maxy:-Infinity,maxz:-Infinity }; comp.set(r, a) }
    a.tris++
    const i = t*9
    for (let k = 0; k < 9; k += 3) {
      const x=v[i+k], y=v[i+k+1], z=v[i+k+2]
      if (x<a.minx) a.minx=x; if (y<a.miny) a.miny=y; if (z<a.minz) a.minz=z
      if (x>a.maxx) a.maxx=x; if (y>a.maxy) a.maxy=y; if (z>a.maxz) a.maxz=z
    }
  }
  const aggs = Array.from(comp.values())
  const diag = (a:Agg) => { const dx=a.maxx-a.minx, dy=a.maxy-a.miny, dz=a.maxz-a.minz; return Math.sqrt(dx*dx+dy*dy+dz*dz) }
  let maxDiag = 0; for (const a of aggs) { const d = diag(a); if (d > maxDiag) maxDiag = d }
  let real = 0
  for (const a of aggs) {
    const isJunk = (a.tris / triCount < JUNK_TRI_RATIO) && (maxDiag > 0 && diag(a) / maxDiag < JUNK_SIZE_RATIO)
    if (!isJunk) real++
  }
  return Math.max(real, 1)
}

// 부호 있는 부피(발산정리) — 절대값 처리 전. 메시 전체 방향(윈딩) 판정에 사용.
function signedVolumeMm3(v: Float32Array): number {
  let vol = 0
  for (let i = 0; i < v.length; i += 9)
    vol += (v[i]*(v[i+4]*v[i+8]-v[i+7]*v[i+5]) - v[i+1]*(v[i+3]*v[i+8]-v[i+6]*v[i+5]) + v[i+2]*(v[i+3]*v[i+7]-v[i+6]*v[i+4])) / 6
  return vol
}

// 메시 이상 검사 결과. badTriangles는 국소 결함(구멍·부분 뒤집힘)에 연루된 삼각형 인덱스 —
// 3D 미리보기에서 해당 삼각형만 따로 빨간색으로 덧그려 "어디가 문제인지" 보여주는 데 사용.
// globallyInverted는 특정 위치가 아니라 모델 전체 방향이 반전된 경우라, 위치 표시 대신
// 앞/뒷면을 다른 색으로 렌더링해서 "전체가 뒤집혔다"는 것 자체를 보여준다.
// 결함 영역(번호 안내용): 인접한 문제 삼각형들을 한 덩어리로 묶고 원인을 표시.
type MeshRegion = { no: number; reason: 'hole'|'flip'|'debris'|'overlap'|'gap'; count: number; tris: number[] }

// 주어진 삼각형 목록을 정점 공유 기준으로 연결 덩어리(영역)로 묶는다.
function groupConnectedTris(v: Float32Array, tris: number[], mergeMm: number): number[][] {
  if (!tris.length) return []
  const q = 1 / Math.max(mergeMm, 1e-4)
  const idMap = new Map<string, number>(); let next = 0
  const gid = (i: number) => { const k = `${Math.round(v[i]*q)},${Math.round(v[i+1]*q)},${Math.round(v[i+2]*q)}`; let x = idMap.get(k); if (x === undefined) { x = next++; idMap.set(k, x) } return x }
  const parent = new Map<number, number>(); tris.forEach(t => parent.set(t, t))
  const find = (x: number): number => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; while (parent.get(x) !== r) { const nx = parent.get(x)!; parent.set(x, r); x = nx } return r }
  const firstForVid = new Map<number, number>()
  for (const t of tris) { const i=t*9; for (const c of [i,i+3,i+6]) { const vd=gid(c); const p=firstForVid.get(vd); if(p===undefined)firstForVid.set(vd,t); else { const ra=find(p),rb=find(t); if(ra!==rb)parent.set(ra,rb) } } }
  const groups = new Map<number, number[]>()
  for (const t of tris) { const r=find(t); const g=groups.get(r); if(g)g.push(t); else groups.set(r,[t]) }
  return Array.from(groups.values())
}
type MeshIssue = { hasIssue: boolean; badTriangles: number[]; globallyInverted: boolean; regions: MeshRegion[] }

// 미세 부스러기(잡티 셸) 감지: 본체와 분리된 아주 작은 덩어리들의 삼각형 목록을 반환.
// 개체수(countObjects)에서는 이런 잡티를 무시하지만, 여기서는 따로 찾아 고객에게 시각 안내한다.
// 판정 기준은 countObjects와 동일(전체 대비 삼각형 1% 미만 '그리고' 최대 덩어리 대비 크기 5% 미만).
function detectJunkShells(v: Float32Array, cfg: MeshCheckCfg): number[][] {
  if (cfg.junkEnabled === false) return []
  const TOL = 0.05, q = 1 / TOL
  const JUNK_TRI_RATIO = (cfg.junkTriPct || 1) / 100
  const JUNK_SIZE_RATIO = (cfg.junkSizePct || 5) / 100
  const id = new Map<string, number>(); let next = 0
  const getId = (i: number) => { const k = `${Math.round(v[i]*q)},${Math.round(v[i+1]*q)},${Math.round(v[i+2]*q)}`; let x = id.get(k); if (x === undefined) { x = next++; id.set(k, x) } return x }
  const triCount = Math.floor(v.length / 9)
  if (triCount === 0) return []
  const triVid: [number, number, number][] = new Array(triCount)
  for (let t = 0; t < triCount; t++) { const i = t*9; triVid[t] = [getId(i), getId(i+3), getId(i+6)] }
  const parent = new Array(next); for (let i = 0; i < next; i++) parent[i] = i
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const union = (a: number, b: number) => { const ra=find(a), rb=find(b); if (ra!==rb) parent[ra]=rb }
  for (const t of triVid) { union(t[0], t[1]); union(t[1], t[2]) }
  type Agg = { tris:number[]; minx:number;miny:number;minz:number; maxx:number;maxy:number;maxz:number }
  const comp = new Map<number, Agg>()
  for (let t = 0; t < triCount; t++) {
    const r = find(triVid[t][0])
    let a = comp.get(r)
    if (!a) { a = { tris:[], minx:Infinity,miny:Infinity,minz:Infinity, maxx:-Infinity,maxy:-Infinity,maxz:-Infinity }; comp.set(r, a) }
    a.tris.push(t)
    const i = t*9
    for (let k = 0; k < 9; k += 3) { const x=v[i+k], y=v[i+k+1], z=v[i+k+2]; if(x<a.minx)a.minx=x; if(y<a.miny)a.miny=y; if(z<a.minz)a.minz=z; if(x>a.maxx)a.maxx=x; if(y>a.maxy)a.maxy=y; if(z>a.maxz)a.maxz=z }
  }
  const aggs = Array.from(comp.values())
  const diag = (a:Agg) => { const dx=a.maxx-a.minx, dy=a.maxy-a.miny, dz=a.maxz-a.minz; return Math.sqrt(dx*dx+dy*dy+dz*dz) }
  let maxDiag = 0; for (const a of aggs) { const d = diag(a); if (d > maxDiag) maxDiag = d }
  const junk: number[][] = []
  for (const a of aggs) {
    const isJunk = (a.tris.length / triCount < JUNK_TRI_RATIO) && (maxDiag > 0 && diag(a) / maxDiag < JUNK_SIZE_RATIO)
    if (isJunk) junk.push(a.tris)
  }
  return junk
}

// 문제 삼각형들을 정점 공유 기준으로 덩어리(영역)로 묶어 번호·원인·중심 계산에 쓸 삼각형 목록을 만든다.
function clusterMeshRegions(
  bad: number[], reason: Map<number,'hole'|'flip'>, getId: (i:number)=>number,
): MeshRegion[] {
  const parent = new Map<number, number>()
  bad.forEach(t => parent.set(t, t))
  const find = (x: number): number => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; while (parent.get(x) !== r) { const nx = parent.get(x)!; parent.set(x, r); x = nx } return r }
  const firstTriForVid = new Map<number, number>()
  for (const t of bad) {
    const i = t * 9
    for (const c of [i, i+3, i+6]) {
      const vid = getId(c)
      const prev = firstTriForVid.get(vid)
      if (prev === undefined) firstTriForVid.set(vid, t)
      else { const ra = find(prev), rb = find(t); if (ra !== rb) parent.set(ra, rb) }
    }
  }
  const groups = new Map<number, number[]>()
  for (const t of bad) { const r = find(t); const g = groups.get(r); if (g) g.push(t); else groups.set(r, [t]) }
  const regions = Array.from(groups.values()).map(tris => {
    let flip = 0, hole = 0
    for (const t of tris) { if (reason.get(t) === 'flip') flip++; else hole++ }
    return { tris, count: tris.length, reason: (flip >= hole ? 'flip' : 'hole') as 'hole'|'flip' }
  })
  regions.sort((a, b) => b.count - a.count)
  return regions.slice(0, 8).map((r, idx) => ({ no: idx + 1, reason: r.reason, count: r.count, tris: r.tris }))
}

// 정점 병합 오차 범위·이상 변 임계값은 관리자 설정(/api/settings?key=mesh_check)에서 조정 가능
// — 값 정의와 설명은 lib/constants.ts의 MeshCheckCfg/DEFAULT_MESH_CHECK 참고.

// 메시(형상) 이상 감지: 구멍(비어있는 경계) · 뒤집힌 면(비정상 위상 또는 전체 반전)
// 정상적으로 닫힌(watertight) 메시는 모든 변(edge)이 반대 방향으로 정확히 한 쌍씩만 존재한다.
// - 어떤 변의 반대 방향 짝이 없으면 → 구멍(경계)
// - 같은 방향으로 같은 변이 두 번 이상 나오면 → 국소적으로 뒤집힌 면 / 비정상 위상
// - 위 국소 검사를 모두 통과해도(위상은 멀쩡해도), 부호 있는 부피가 음수면 메시 전체가 뒤집힌 것
//   (일부 익스포터·미러링에서 발생) → 이것도 "뒤집힌 면"으로 판정
// 완전한 형상 검증기는 아니며, 참고용 휴리스틱이다.
function detectMeshIntegrityIssue(v: Float32Array, cfg: MeshCheckCfg): MeshIssue {
  const q = 1 / cfg.vertexMergeMm
  const key = (i: number) => `${Math.round(v[i]*q)},${Math.round(v[i+1]*q)},${Math.round(v[i+2]*q)}`
  const idOf = new Map<string, number>(); let next = 0
  const getId = (i: number) => { const k = key(i); let x = idOf.get(k); if (x === undefined) { x = next++; idOf.set(k, x) } return x }
  // 방향 있는 변(edge) → 그 변을 가진 삼각형 인덱스들 (정상이면 보통 변마다 삼각형 1개)
  const edgeTris = new Map<string, number[]>()
  const triCount = Math.floor(v.length / 9)
  for (let t = 0; t < triCount; t++) {
    const i = t * 9
    const a = getId(i), b = getId(i+3), c = getId(i+6)
    for (const [p, q] of [[a,b],[b,c],[c,a]] as [number, number][]) {
      const k = `${p}>${q}`
      const arr = edgeTris.get(k)
      if (arr) arr.push(t); else edgeTris.set(k, [t])
    }
  }
  let anomalies = 0
  const badSet = new Set<number>()
  const reason = new Map<number, 'hole'|'flip'>()   // 삼각형별 원인: 뒤집힘/비정상 위상 | 구멍(열린 경계)
  edgeTris.forEach((tris, k) => {
    if (tris.length > 1) { anomalies += tris.length - 1; tris.forEach(t => { badSet.add(t); reason.set(t, 'flip') }); return }
    const parts = k.split('>')
    if (!edgeTris.has(`${parts[1]}>${parts[0]}`)) { anomalies++; const t = tris[0]; badSet.add(t); if (!reason.has(t)) reason.set(t, 'hole') }
  })
  // 부동소수점 스냅 경계에서 생기는 소수의 미세 오차는 무시하고, 임계값을 넘는 경우만 결함으로 판정.
  const localIssue = anomalies > cfg.anomalyThreshold
  // 전역 반전 검사(국소 결함이 없을 때만 의미 있음): 부피가 의미 있는 크기인데 부호가 음수면
  // (=전체 노멀이 안쪽을 향함) 이상으로 판정
  const vol = signedVolumeMm3(v)
  const globallyInverted = !localIssue && Math.abs(vol) > 1 && vol < 0
  const badTriangles = localIssue ? Array.from(badSet) : []
  return {
    hasIssue: localIssue || globallyInverted,
    badTriangles,
    globallyInverted,
    regions: localIssue ? clusterMeshRegions(badTriangles, reason, getId) : [],
  }
}

// 얇은 벽 가능성 감지: 표본 삼각형 표면에서 안쪽으로 광선을 쏴 반대쪽 벽까지의 거리를 측정.
// 대부분의 FDM/SLA 출력에서 문제가 되는 최소 두께(mm) 미만 지점이 여러 곳이면 "가능성"으로 표시.
// 정밀 CAD 수준의 벽 두께 분석이 아닌 근사 휴리스틱이다.
function detectThinWalls(geometry: any, v: Float32Array, minWallMM = 1.2): boolean {
  try {
    const triCount = v.length / 9
    if (triCount === 0) return false
    const sampleCount = Math.min(24, triCount)
    const stride = Math.max(1, Math.floor(triCount / sampleCount))
    const raycaster = new THREE.Raycaster()
    raycaster.far = Math.max(minWallMM * 5, 20)
    // DoubleSide 필수: 벽 안쪽에서 반대쪽 면의 뒷면을 향해 광선을 쏘기 때문에, 앞면만 감지하는 기본값으로는 항상 놓친다.
    const probe = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
    let thinHits = 0, sampled = 0
    for (let t = 0; t < triCount && sampled < sampleCount; t += stride, sampled++) {
      const i = t * 9
      const ax=v[i],ay=v[i+1],az=v[i+2], bx=v[i+3],by=v[i+4],bz=v[i+5], cx=v[i+6],cy=v[i+7],cz=v[i+8]
      const cxm=(ax+bx+cx)/3, cym=(ay+by+cy)/3, czm=(az+bz+cz)/3
      const ux=bx-ax, uy=by-ay, uz=bz-az, wx=cx-ax, wy=cy-ay, wz=cz-az
      let nx=uy*wz-uz*wy, ny=uz*wx-ux*wz, nz=ux*wy-uy*wx
      const len = Math.sqrt(nx*nx+ny*ny+nz*nz) || 1
      nx/=len; ny/=len; nz/=len
      const eps = 0.01
      raycaster.set(
        new THREE.Vector3(cxm - nx*eps, cym - ny*eps, czm - nz*eps),
        new THREE.Vector3(-nx, -ny, -nz)
      )
      const hits = raycaster.intersectObject(probe, false)
      if (hits.length > 0 && hits[0].distance < minWallMM) thinHits++
    }
    return thinHits >= 2
  } catch { return false }
}

// 위 두 검사를 종합해 경고 코드 배열('mesh' | 'thin')과 메시 이상 상세(위치 표시용)를 반환.
// 대용량 메시는 성능을 위해 건너뜀.
function computeMeshWarnings(v: Float32Array, geometry: any, meshCfg: MeshCheckCfg): { warnings: string[]; meshIssue: MeshIssue | null } {
  const triCount = v.length / 9
  if (triCount === 0 || triCount > 800000) return { warnings: [], meshIssue: null }
  const warnings: string[] = []
  let meshIssue: MeshIssue | null = null
  try {
    meshIssue = detectMeshIntegrityIssue(v, meshCfg)
    if (meshIssue.hasIssue) warnings.push('mesh')
  } catch { meshIssue = null }
  if (detectThinWalls(geometry, v)) warnings.push('thin')

  // 아래 항목(겹침·간격·부스러기)은 고객에게 번호로 시각 안내만 하고,
  // 자동견적 흐름 유지를 위해 'mesh' 경고(=담당자 견적 전환)는 추가하지 않는다.
  const addRegions = (groups: number[][], reason: MeshRegion['reason']) => {
    const base = meshIssue ?? { hasIssue: false, badTriangles: [], globallyInverted: false, regions: [] }
    if (base.globallyInverted || !groups.length) return
    const regions = base.regions.slice()
    let badTriangles = base.badTriangles.slice()
    groups.sort((a, b) => b.length - a.length)
    for (const tris of groups) {
      if (regions.length >= 12) break
      regions.push({ no: regions.length + 1, reason, count: tris.length, tris })
      badTriangles = badTriangles.concat(tris)
    }
    meshIssue = { hasIssue: true, badTriangles, globallyInverted: false, regions }
  }

  // 서피스 겹침(자기교차) · 좁은 간격(간섭) 감지
  try {
    if ((!meshIssue || !meshIssue.globallyInverted) && (meshCfg.overlapEnabled || meshCfg.gapEnabled)) {
      const { overlap, gap } = detectProximityIssues(v, {
        gapMinMm: meshCfg.gapMinMm, overlapEnabled: meshCfg.overlapEnabled,
        gapEnabled: meshCfg.gapEnabled, vertexMergeMm: meshCfg.vertexMergeMm,
      })
      if (overlap.length) addRegions(groupConnectedTris(v, overlap, meshCfg.vertexMergeMm), 'overlap')
      if (gap.length) addRegions(groupConnectedTris(v, gap, meshCfg.vertexMergeMm), 'gap')
    }
  } catch {}

  // 미세 부스러기(잡티 셸)
  try {
    const junk = detectJunkShells(v, meshCfg)
    if (junk.length) addRegions(junk, 'debris')
  } catch {}

  return { warnings, meshIssue }
}

// ── STL 뷰어 ──────────────────────────────────────────
// 3D 화면에 결함 번호를 떠 있는 빨간 원형 배지로 표시하는 스프라이트 생성
function makeNumberBadge(no: number): any {
  const size = 128
  const cv = document.createElement('canvas'); cv.width = size; cv.height = size
  const ctx = cv.getContext('2d')!
  ctx.beginPath(); ctx.arc(size/2, size/2, size/2 - 6, 0, Math.PI*2)
  ctx.fillStyle = '#ef4444'; ctx.fill()
  ctx.lineWidth = 8; ctx.strokeStyle = '#ffffff'; ctx.stroke()
  ctx.fillStyle = '#ffffff'; ctx.font = 'bold 74px sans-serif'
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(String(no), size/2, size/2 + 4)
  const tex = new THREE.CanvasTexture(cv)
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true })
  return new THREE.Sprite(mat)
}

type STLInfo = { x:number; y:number; z:number; volume:number; surfaceArea:number; objectCount:number|null; warnings:string[] }
function STLViewer({ file, onAnalyzed, height=240, meshCfg=DEFAULT_MESH_CHECK }: { file:File; onAnalyzed:(i:STLInfo)=>void; height?:number; meshCfg?:MeshCheckCfg }) {
  const mountRef = useRef<HTMLDivElement>(null)
  const cameraRef = useRef<any>(null)
  const controlsRef = useRef<any>(null)
  const homeRef = useRef<{ pos:any; target:any }|null>(null)
  const regionFociRef = useRef<{ no:number; center:any; radius:number }[]>([])
  const labelSpritesRef = useRef<any[]>([])
  const [activeRegion, setActiveRegion] = useState<number|null>(null)
  const [info, setInfo] = useState<STLInfo|null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(false)
  // 메시 이상이 어떻게 시각화됐는지(국소 결함 하이라이트 vs 전역 반전 앞/뒷면 색 구분) — 안내 문구용
  const [issueMode, setIssueMode] = useState<'local'|'global'|null>(null)
  const [issueRegions, setIssueRegions] = useState<MeshRegion[]>([])

  useEffect(() => {
    if (!file) return
    let disposed = false
    let renderer: THREE.WebGLRenderer | null = null
    let controls: any = null
    let geometry: THREE.BufferGeometry | null = null
    let material: THREE.Material | null = null
    let backMaterial: THREE.Material | null = null
    let highlightGeometry: THREE.BufferGeometry | null = null
    let highlightMaterial: THREE.Material | null = null
    let wireframeGeometry: THREE.BufferGeometry | null = null
    let wireframeMaterial: THREE.Material | null = null
    let labelSprites: any[] = []
    let ro: ResizeObserver | null = null
    let animId = 0
    setLoading(true); setErr(false); setIssueMode(null); setIssueRegions([]); setActiveRegion(null)

    file.arrayBuffer().then(async buf => {
      if (disposed) return
      try {
        const ext = file.name.split('.').pop()?.toLowerCase()
        if (ext === 'stp' || ext === 'step') {
          // STEP/STP 파싱: CAD 커널(occt-import-js, WASM)로 삼각형화 후 STL과 동일한 정점 배열로 변환
          const verts0 = await parseStepToTriangleSoup(buf as ArrayBuffer)
          if (disposed) return
          geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(verts0, 3))
        } else {
          // STL 파싱 (바이너리/아스키 자동 + 비정상 삼각형 수 방어)
          const verts0 = parseStlToTriangleSoup(buf as ArrayBuffer)
          if (!verts0.length) throw new Error('STL에서 삼각형을 읽지 못했습니다 (파일 형식 확인 필요)')
          geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(verts0, 3))
        }

        // 분석용: 위치 배열로 부피·크기·개체수 계산 (원본 기준, 정확)
        const verts = geometry.getAttribute('position').array as Float32Array
        const bbox = calcBBox(verts)
        const volume = calcVolume(verts)
        const surfaceArea = calcSurfaceArea(verts)
        const triCount = verts.length / 9
        let objectCount: number | null = null
        if (triCount > 0 && triCount <= 800000) objectCount = countObjects(verts)
        const { warnings, meshIssue } = computeMeshWarnings(verts, geometry, meshCfg)
        const si: STLInfo = { x:bbox.x, y:bbox.y, z:bbox.z, volume, surfaceArea, objectCount, warnings }
        setInfo(si); onAnalyzed(si)

        const mount = mountRef.current
        if (!mount) { setLoading(false); return }
        const W = mount.clientWidth || 500
        const H = height

        // 렌더링 준비
        geometry.center()
        geometry.computeVertexNormals()
        geometry.computeBoundingSphere()
        const radius = geometry.boundingSphere?.radius || 1

        const scene = new THREE.Scene()
        scene.background = new THREE.Color(0xeef1f5)

        const camera = new THREE.PerspectiveCamera(35, W/H, radius*0.01, radius*100)
        const dist = radius / Math.sin((35 * Math.PI/180)/2) * 1.25
        camera.position.set(dist*0.55, dist*0.4, dist*0.95)

        renderer = new THREE.WebGLRenderer({ antialias: true })
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
        renderer.setSize(W, H)
        renderer.domElement.style.width = '100%'
        renderer.domElement.style.height = '100%'
        renderer.domElement.style.display = 'block'
        mount.appendChild(renderer.domElement)

        // 조명 (그림자 없음) — 음영 대비를 높여 입체감 강조
        scene.add(new THREE.AmbientLight(0xffffff, 0.45))
        const d1 = new THREE.DirectionalLight(0xffffff, 1.25); d1.position.set(1, 1.4, 1); scene.add(d1)
        const d2 = new THREE.DirectionalLight(0xffffff, 0.4); d2.position.set(-1, 0.4, -0.9); scene.add(d2)

        // 남색 계열 단색 면
        material = new THREE.MeshStandardMaterial({ color: 0x3a5a92, metalness: 0.2, roughness: 0.5 })
        const mesh = new THREE.Mesh(geometry, material)
        scene.add(mesh)

        // 메시 이상 위치 시각화 — 다른 견적 사이트에서는 안 걸리는 파일이 왜 여기서 걸리는지
        // 고객·관리자가 직접 눈으로 확인할 수 있도록 문제 지점을 표시한다.
        // (geometry.center() 이후이므로 verts는 이미 화면에 보이는 좌표계로 이동된 상태)
        if (meshIssue?.hasIssue) {
          if (meshIssue.globallyInverted) {
            // 전역 반전: 특정 위치가 아니라 모델 전체 방향이 반대라, 앞면/뒷면을 다른 색으로 렌더링.
            // 정상 모델은 바깥에서 봤을 때 거의 전부 앞면(파란색)으로 보이고,
            // 전체가 뒤집힌 모델은 거의 전부 뒷면(빨간색)으로 보여서 한눈에 구분됨.
            backMaterial = new THREE.MeshStandardMaterial({ color: 0xef4444, metalness: 0.2, roughness: 0.5, side: THREE.BackSide })
            scene.add(new THREE.Mesh(geometry, backMaterial))
            setIssueMode('global')
          } else if (meshIssue.badTriangles.length > 0) {
            // 국소 결함(구멍·부분 뒤집힌 면): 문제로 잡힌 삼각형만 따로 빨간색+흰색 윤곽선으로 덧그림
            const badVerts = new Float32Array(meshIssue.badTriangles.length * 9)
            meshIssue.badTriangles.forEach((t, idx) => { badVerts.set(verts.subarray(t*9, t*9+9), idx*9) })
            highlightGeometry = new THREE.BufferGeometry()
            highlightGeometry.setAttribute('position', new THREE.BufferAttribute(badVerts, 3))
            highlightGeometry.computeVertexNormals()
            highlightMaterial = new THREE.MeshStandardMaterial({
              color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 0.35,
              metalness: 0.1, roughness: 0.6, side: THREE.DoubleSide,
              polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
            })
            scene.add(new THREE.Mesh(highlightGeometry, highlightMaterial))
            // 작은 결함도 눈에 띄도록 흰색 윤곽선을 덧그림(항상 위에 보이게 depthTest 끔)
            wireframeGeometry = new THREE.WireframeGeometry(highlightGeometry)
            wireframeMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 })
            scene.add(new THREE.LineSegments(wireframeGeometry, wireframeMaterial))
            // 결함 영역마다 번호 배지를 해당 위치(영역 중심)에 3D로 표시 — 아래 설명 목록의 번호와 일치
            const modelSize = Math.max(bbox.x, bbox.y, bbox.z) || 10
            const foci: { no:number; center:any; radius:number }[] = []
            meshIssue.regions.forEach(rg => {
              let cx=0, cy=0, cz=0, n=0
              rg.tris.forEach(t => { const i=t*9; for (const c of [i,i+3,i+6]) { cx+=verts[c]; cy+=verts[c+1]; cz+=verts[c+2]; n++ } })
              if (n === 0) return
              const center = new THREE.Vector3(cx/n, cy/n, cz/n)
              let rad = 0
              rg.tris.forEach(t => { const i=t*9; for (const c of [i,i+3,i+6]) { const dx=verts[c]-center.x, dy=verts[c+1]-center.y, dz=verts[c+2]-center.z; rad=Math.max(rad, Math.sqrt(dx*dx+dy*dy+dz*dz)) } })
              foci.push({ no: rg.no, center, radius: rad || modelSize*0.02 })
              const badge = makeNumberBadge(rg.no)
              badge.position.copy(center)
              const s = modelSize * 0.14
              badge.scale.set(s, s, 1)
              badge.renderOrder = 999
              scene.add(badge); labelSprites.push(badge)
            })
            regionFociRef.current = foci
            labelSpritesRef.current = labelSprites
            setIssueRegions(meshIssue.regions)
            setIssueMode('local')
          }
        }

        cameraRef.current = camera
        controls = new OrbitControls(camera, renderer.domElement)
        controls.enableDamping = true
        controls.dampingFactor = 0.1
        controls.target.set(0, 0, 0)
        controls.update()
        controlsRef.current = controls
        homeRef.current = { pos: camera.position.clone(), target: controls.target.clone() }

        const animate = () => {
          if (disposed || !renderer) return
          animId = requestAnimationFrame(animate)
          controls.update()
          renderer.render(scene, camera)
        }
        animate()

        ro = new ResizeObserver(() => {
          if (!renderer || !mount) return
          const w = mount.clientWidth || W
          renderer.setSize(w, H)
          camera.aspect = w / H
          camera.updateProjectionMatrix()
        })
        ro.observe(mount)

        setLoading(false)
      } catch {
        setErr(true); setLoading(false)
      }
    }).catch(() => { if (!disposed) { setErr(true); setLoading(false) } })

    return () => {
      disposed = true
      cancelAnimationFrame(animId)
      ro?.disconnect()
      try { controls?.dispose?.() } catch {}
      try { geometry?.dispose() } catch {}
      try { (material as any)?.dispose?.() } catch {}
      try { (backMaterial as any)?.dispose?.() } catch {}
      try { highlightGeometry?.dispose() } catch {}
      try { (highlightMaterial as any)?.dispose?.() } catch {}
      try { wireframeGeometry?.dispose() } catch {}
      try { (wireframeMaterial as any)?.dispose?.() } catch {}
      try { labelSprites.forEach(sp => { sp.material?.map?.dispose?.(); sp.material?.dispose?.() }) } catch {}
      if (renderer) {
        renderer.dispose()
        const dom = renderer.domElement
        if (dom && dom.parentNode) dom.parentNode.removeChild(dom)
      }
    }
  }, [file, height, meshCfg.vertexMergeMm, meshCfg.anomalyThreshold, meshCfg.junkEnabled, meshCfg.junkTriPct, meshCfg.junkSizePct, meshCfg.overlapEnabled, meshCfg.gapEnabled, meshCfg.gapMinMm])

  // 번호 클릭 시 해당 결함 부위를 미리보기 화면에서 크게(10배 이상) 확대
  const focusRegion = (no: number) => {
    const cam = cameraRef.current, ctr = controlsRef.current, home = homeRef.current
    const f = regionFociRef.current.find(x => x.no === no)
    if (!cam || !ctr || !home || !f) return
    const homeDist = home.pos.distanceTo(home.target)
    // 영역이 화면에 꽉 차도록 맞추되(fitDist), 최소 10배 이상 확대(= homeDist/10 이하)로 보장.
    // 미세 부스러기처럼 아주 작은 영역은 fitDist가 작아 더 크게 확대된다.
    const fov = (cam.fov || 35) * Math.PI / 180
    const fitDist = (f.radius || homeDist * 0.01) / Math.tan(fov / 2) * 1.8
    const dist = Math.max(0.05, Math.min(fitDist, homeDist / 10))
    let dir = new THREE.Vector3().subVectors(cam.position, ctr.target)
    if (dir.lengthSq() < 1e-6) dir.set(0.55, 0.4, 0.95)
    dir.normalize()
    ctr.target.copy(f.center)
    cam.position.copy(f.center).addScaledVector(dir, dist)
    cam.near = Math.max(dist / 200, 0.01); cam.updateProjectionMatrix()
    ctr.update()
    // 확대 시 번호 배지는 숨겨 문제 부위(빨간 면)만 크게 보이도록 한다.
    labelSpritesRef.current.forEach(sp => { sp.visible = false })
    setActiveRegion(no)
  }
  const resetView = () => {
    const cam = cameraRef.current, ctr = controlsRef.current, home = homeRef.current
    if (!cam || !ctr || !home) return
    cam.position.copy(home.pos); ctr.target.copy(home.target); ctr.update()
    labelSpritesRef.current.forEach(sp => { sp.visible = true })
    setActiveRegion(null)
  }

  return (
    <div style={{borderRadius:10,overflow:'hidden',border:'1.5px solid #e5e7eb'}}>
      <div ref={mountRef} style={{position:'relative',background:'#eef1f5',height,touchAction:'none'}}>
        {loading&&<div style={{position:'absolute',inset:0,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:8,color:'#6b7280',zIndex:1}}>
          <div style={{fontSize:12}}>분석 중...</div>
        </div>}
        {err&&<div style={{position:'absolute',inset:0,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:6,color:'#9ca3af',zIndex:1}}>
          <div style={{fontSize:12}}>미리보기 불가</div>
        </div>}
        {!loading&&!err&&<div style={{position:'absolute',bottom:6,right:8,fontSize:10,color:'#6b7280',background:'rgba(255,255,255,0.85)',padding:'2px 7px',borderRadius:5,pointerEvents:'none',zIndex:1}}>
          드래그·회전 | 휠·핀치·확대 | 우클릭·이동
        </div>}
      </div>
      {info&&(
        <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',borderTop:'1px solid #e5e7eb',background:'#fff'}}>
          {[['X',info.x+'mm'],['Y',info.y+'mm'],['Z',info.z+'mm'],['부피',info.volume+'㎤']].map(([l,v],i)=>(
            <div key={l} style={{padding:'7px 8px',textAlign:'center',borderRight:i<3?'1px solid #e5e7eb':'none'}}>
              <div style={{fontSize:9,color:'#9ca3af',fontWeight:700,textTransform:'uppercase' as const,marginBottom:2}}>{l}</div>
              <div style={{fontSize:12,fontWeight:700}}>{v}</div>
            </div>
          ))}
        </div>
      )}
      {issueMode && (
        <div style={{padding:'9px 11px',borderTop:'1px solid #fca5a5',background:'#fef2f2',fontSize:11,color:'#b91c1c',lineHeight:1.55}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,marginBottom:5}}>
            <div style={{fontWeight:800}}>⚠ 모델 파일에서 출력 문제 요인이 감지되었습니다</div>
            {issueMode === 'local' && activeRegion !== null && (
              <button onClick={resetView} style={{flexShrink:0,fontSize:10,color:'#b91c1c',background:'#fff',border:'1px solid #fca5a5',borderRadius:6,padding:'3px 8px',cursor:'pointer',fontWeight:700}}>전체 보기</button>
            )}
          </div>
          {issueMode === 'global' ? (
            <div>모델 <b>전체 면 방향이 뒤집혀</b> 있습니다(전역 반전). 빨간색으로 보이는 면이 뒤집힌 면이며, 출력 전 노멀(면 방향) 재계산이 필요합니다.</div>
          ) : (
            <>
              <div style={{marginBottom:6}}>아래 번호를 누르면 해당 부위를 확대해서 보여드립니다. 3D 화면의 번호와 같습니다.</div>
              <div style={{display:'grid',gap:5}}>
                {issueRegions.map(r => (
                  <button key={r.no} onClick={()=>focusRegion(r.no)}
                    style={{display:'flex',gap:8,alignItems:'stretch',textAlign:'left',width:'100%',cursor:'pointer',
                      background: activeRegion===r.no ? '#fee2e2' : '#fff',
                      border:'1px solid '+(activeRegion===r.no?'#ef4444':'#fecaca'), borderRadius:8, padding:6}}>
                    <span style={{flexShrink:0,width:22,height:22,borderRadius:'50%',background:'#ef4444',color:'#fff',fontWeight:800,fontSize:12,display:'flex',alignItems:'center',justifyContent:'center'}}>{r.no}</span>
                    <span style={{flex:1}}>
                      <span style={{display:'block',fontWeight:700,marginBottom:1}}>{
                        r.reason === 'flip' ? '뒤집힌 면 / 비정상 위상'
                        : r.reason === 'debris' ? '미세 부스러기 (떨어진 작은 조각)'
                        : r.reason === 'overlap' ? '서피스 겹침 (면 교차)'
                        : r.reason === 'gap' ? '좁은 간격 (출력 간섭)'
                        : '구멍(열린 경계)'}</span>
                      <span style={{color:'#9f1239'}}>
                        {r.reason === 'flip'
                          ? '면 방향이 반대이거나 면이 겹쳐 있어, 슬라이서가 안/밖을 잘못 인식해 출력 오류가 날 수 있습니다.'
                          : r.reason === 'debris'
                          ? '본체와 분리된 아주 작은 파편입니다. 출력 전 제거가 필요하며, 의도된 부품이라면 요청사항에 적어 주세요.'
                          : r.reason === 'overlap'
                          ? '면이 서로 뚫고 지나가거나 겹쳐 있습니다. 합치기(boolean) 처리가 필요할 수 있습니다.'
                          : r.reason === 'gap'
                          ? '마주 보는 면 사이 간격이 너무 좁아, 출력 시 서로 붙어버릴 수 있습니다.'
                          : '면이 닫히지 않은 열린 경계입니다. 출력 시 형상이 새거나 결손이 생길 수 있습니다.'}
                      </span>
                      <span style={{display:'block',color:'#ef4444',fontSize:10,fontWeight:700,marginTop:2}}>클릭하면 확대 ↗</span>
                    </span>
                  </button>
                ))}
              </div>
              <div style={{marginTop:6,color:'#9ca3af'}}>※ 참고용 자동 감지입니다. 이대로 접수하셔도 담당자가 확인 후 진행합니다.</div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ── 타입 ──────────────────────────────────────────────
type FileItem = {
  id:string; file:File
  vol:number|null; sizeX:number|null; sizeY:number|null; sizeZ:number|null; objectCount:number|null
  method:string; material:string; density:number; coefficient:number; minPrice:number; color:string; quality:string; factor:number; infill:number; surfaceArea:number|null
  qty:number; note:string; warnings:string[]
}
type CustomerForm = { name:string; email:string; company:string; phone:string; address:string; addressDetail:string }

// ── 설정 기반 옵션 헬퍼 (options는 항상 정규화되어 존재) ──
function getMethodCfg(options: PrintOptions, method: string): MethodCfg {
  return options[method] || defaultMethodCfg(method)
}
function getMaterials(options: PrintOptions, method: string): MaterialCfg[] {
  const ms = getMethodCfg(options, method).materials
  return ms.length ? ms : defaultMethodCfg(method).materials
}
function getColorsOf(materials: MaterialCfg[], materialName: string): string[] {
  return materials.find(m => m.name === materialName)?.colors || []
}
function getQualities(options: PrintOptions, method: string): QualityCfg[] {
  const qs = getMethodCfg(options, method).qualities
  return qs.length ? qs : defaultMethodCfg(method).qualities
}
function getEnabledMethods(options: PrintOptions): [string, typeof METHODS[string]][] {
  return Object.entries(METHODS).filter(([k]) => options[k]?.enabled !== false)
}

// 한 파일(라인)의 예상 금액: 가격식 결과에 소재별 최소 금액을 하한으로 적용
function linePrice(it: FileItem, options: PrintOptions): number {
  if (!it.vol) return 0
  let p: number
  if (it.method === 'FDM') {
    const cfg = options['FDM']
    const tEff = cfg?.shellThickness ?? 1.1
    const kLoss = cfg?.lossFactor ?? 1.04
    p = calcPriceFDM(it.vol, it.surfaceArea || 0, it.density, it.coefficient, it.qty, it.factor, it.infill, tEff, kLoss)
  } else {
    // 기타 방식(SLA/SLS/MJF)은 기존 방식 유지 — infill(%)이 재료비율 배수 역할(기본 100=×1.0)
    p = calcPriceV2(it.vol, it.density, it.coefficient, it.qty, it.factor, (it.infill ?? 100) / 100)
  }
  return Math.max(p, it.minPrice || 0)
}

// 파일별 추정 무게(g) — 배송비 산정용. 담당자 견적/무게 미상은 0.
function itemMassG(it: FileItem, options: PrintOptions): number {
  if (!it.vol) return 0
  const qty = it.qty || 1
  if (it.method === 'FDM') {
    const cfg = options['FDM']
    const tEff = cfg?.shellThickness ?? 1.1
    const kLoss = cfg?.lossFactor ?? 1.04
    const alpha = Math.min(Math.max(it.infill || 0, 0), 100) / 100
    let vShell = (it.surfaceArea || 0) * (Math.max(tEff, 0) / 10)
    if (vShell > it.vol) vShell = it.vol
    const vInfill = Math.max(it.vol - vShell, 0)
    return it.density * (vShell + vInfill * alpha) * qty * kLoss
  }
  return it.vol * it.density * qty
}

// 관리자 확인용 계산 근거(중간값 포함). 제출 시 저장되어 관리자 상세에서 표시됨.
function calcDetail(it: FileItem, options: PrintOptions): any {
  const r2 = (n: number) => Math.round(n * 100) / 100
  const density = it.density, coeff = it.coefficient, factor = it.factor, qty = it.qty
  const vol = it.vol || 0, surf = it.surfaceArea || 0
  const price = linePrice(it, options)
  if (it.method === 'FDM') {
    const cfg = options['FDM']
    const tEff = cfg?.shellThickness ?? 1.1
    const kLoss = cfg?.lossFactor ?? 1.04
    const alpha = Math.min(Math.max(it.infill || 0, 0), 100) / 100
    let vShell = surf * (Math.max(tEff, 0) / 10)
    if (vShell > vol) vShell = vol
    const vInfill = Math.max(vol - vShell, 0)
    const mass = density * (vShell + vInfill * alpha) * qty * kLoss
    return {
      method: 'FDM', volume: vol, surfaceArea: surf, infill: it.infill,
      shellThickness: tEff, lossFactor: kLoss, density, coefficient: coeff, factor, qty,
      vShell: r2(vShell), vInfill: r2(vInfill), mass: r2(mass), minPrice: it.minPrice || 0, price,
    }
  }
  return {
    method: it.method, volume: vol, density, coefficient: coeff, factor, qty,
    materialRatio: it.infill ?? 100, mass: r2(vol * density * qty), minPrice: it.minPrice || 0, price,
  }
}

// 자동 견적이 어려워 담당자 수동 견적이 필요한 파일인지 판정 (다중 개체 또는 최대 출력 사이즈 초과)
function itemNeedsManual(it: FileItem, options: PrintOptions): boolean {
  if (it.objectCount != null && it.objectCount > 1) return true
  const m = getMaterials(options, it.method).find(x => x.name === it.material)
  if (m) {
    if (m.maxX > 0 && it.sizeX != null && it.sizeX > m.maxX) return true
    if (m.maxY > 0 && it.sizeY != null && it.sizeY > m.maxY) return true
    if (m.maxZ > 0 && it.sizeZ != null && it.sizeZ > m.maxZ) return true
  }
  return false
}

// 위 사유(다중 개체·크기 초과) 또는 메시 이상(구멍·뒤집힌 면) 또는 고객이 요청사항을 입력한 경우까지 포함해 "담당자 견적" 표시가 필요한지 판정.
// itemNeedsManual과 달리 다음 단계 진행을 막지 않는다 — 안내만 하고 자동으로 진행 가능.
function itemIsManualQuote(it: FileItem, options: PrintOptions): boolean {
  const meshIssue = Array.isArray(it.warnings) && it.warnings.includes('mesh')
  return itemNeedsManual(it, options) || it.note.trim() !== '' || meshIssue
}

// ── FileItem 초기값 (설정 기반) ───────────────────────
function newFileItem(file: File, options: PrintOptions): FileItem {
  const enabledMethods = getEnabledMethods(options)
  const method = enabledMethods[0]?.[0] || 'FDM'
  const materials = getMaterials(options, method)
  const mat = materials[0]
  const colors = mat?.colors || []
  const quals = getQualities(options, method)
  return {
    id: Math.random().toString(36).slice(2),
    file, vol:null, surfaceArea:null, sizeX:null, sizeY:null, sizeZ:null, objectCount:null,
    method,
    material: mat?.name || '',
    density:  mat?.density || 1.0,
    coefficient: mat?.coefficient || 1000,
    minPrice: mat?.minPrice || 0,
    color:    colors[0] || '',
    quality:  quals[0]?.name || '',
    factor:   quals[0]?.factor || 1.0,
    infill:   quals[0]?.infill ?? 100,
    qty: 1, note: '', warnings: [],
  }
}

const S: Record<string,React.CSSProperties> = {
  wrap: {maxWidth:820,margin:'0 auto',padding:'20px 16px 60px'},
  card: {background:'#fff',borderRadius:16,border:'1px solid #e5e7eb',overflow:'hidden'},
  body: {padding:'24px 24px'},
  grp:  {display:'flex',flexDirection:'column',gap:5},
  lbl:  {fontSize:11,fontWeight:700,color:'#374151',textTransform:'uppercase',letterSpacing:'.4px'} as React.CSSProperties,
  inp:  {padding:'9px 11px',border:'1.5px solid #d1d5db',borderRadius:8,fontSize:13,fontFamily:'inherit',outline:'none'},
  btn:  {padding:'10px 22px',borderRadius:10,fontSize:14,fontWeight:600,cursor:'pointer',border:'none',display:'inline-flex',alignItems:'center',gap:6},
  sBtn: {background:'#fff',color:'#374151',border:'1.5px solid #d1d5db',padding:'9px 20px',borderRadius:10,fontSize:13,fontWeight:600,cursor:'pointer'},
}

// 단일 옵션(선택 불가)일 때 고정 표시
function Fixed({ text }: { text: string }) {
  return <div style={{padding:'9px 11px',border:'1.5px solid #e5e7eb',borderRadius:8,fontSize:12,background:'#f9fafb',color:'#374151'}}>{text || '-'}</div>
}

// ── 파일 아이템 카드 ──────────────────────────────────
function FileItemCard({ item, idx, options, meshCfg, onChange, onRemove, isMobile }: {
  item: FileItem; idx: number; options: PrintOptions; meshCfg: MeshCheckCfg
  onChange: (id:string, key:keyof FileItem, val:any)=>void
  onRemove: (id:string)=>void
  isMobile: boolean
}) {
  const enabledMethods = getEnabledMethods(options)
  const materials      = getMaterials(options, item.method)
  const colors         = getColorsOf(materials, item.material)
  const qualities      = getQualities(options, item.method)

  // 방식 변경 시 귀속 설정 초기화
  const updMethod = (m: string) => {
    const mats  = getMaterials(options, m)
    const mat   = mats[0]
    const quals = getQualities(options, m)
    onChange(item.id, 'method',   m)
    onChange(item.id, 'material', mat?.name || '')
    onChange(item.id, 'density',  mat?.density || 1.0)
    onChange(item.id, 'coefficient', mat?.coefficient || 1000)
    onChange(item.id, 'minPrice', mat?.minPrice || 0)
    onChange(item.id, 'color',    mat?.colors?.[0] || '')
    onChange(item.id, 'quality',  quals[0]?.name || '')
    onChange(item.id, 'factor',   quals[0]?.factor || 1.0)
    onChange(item.id, 'infill',   quals[0]?.infill ?? 100)
  }
  // 소재 변경 시 밀도·단가계수·색상 갱신 (색상은 소재에 종속)
  const updMaterial = (name: string) => {
    const mat = materials.find(x => x.name === name)
    onChange(item.id, 'material', name)
    onChange(item.id, 'density',  mat?.density || 1.0)
    onChange(item.id, 'coefficient', mat?.coefficient || 1000)
    onChange(item.id, 'minPrice', mat?.minPrice || 0)
    onChange(item.id, 'color',    mat?.colors?.[0] || '')
  }

  const isCAD = MODEL_EXTS.includes(modelExtOf(item.file.name))
  const price = linePrice(item, options)

  // 선택 소재의 최대 출력 사이즈 + 초과 여부
  const matCfg = materials.find(m => m.name === item.material)
  const hasMax = !!matCfg && (matCfg.maxX > 0 || matCfg.maxY > 0 || matCfg.maxZ > 0)
  const overX = !!matCfg && matCfg.maxX > 0 && item.sizeX != null && item.sizeX > matCfg.maxX
  const overY = !!matCfg && matCfg.maxY > 0 && item.sizeY != null && item.sizeY > matCfg.maxY
  const overZ = !!matCfg && matCfg.maxZ > 0 && item.sizeZ != null && item.sizeZ > matCfg.maxZ
  const overSize = overX || overY || overZ
  const multiObject = item.objectCount != null && item.objectCount > 1
  const meshIssue = Array.isArray(item.warnings) && item.warnings.includes('mesh')   // 메시 이상(구멍·뒤집힌 면)
  const thinWall = Array.isArray(item.warnings) && item.warnings.includes('thin')    // 얇은 벽 가능성(참고용, 담당자 견적 전환 사유 아님)
  const noteManual = item.note.trim() !== ''    // 요청사항 입력 → 담당자 견적으로 전환(진행은 막지 않음)
  const manualQuote = itemIsManualQuote(item, options)   // 사이즈 초과·다중 개체·메시 이상·요청사항 중 하나라도 있으면 담당자 견적(진행은 막지 않음)
  const manualReasons = [
    overSize && '사이즈 초과',
    multiObject && '개체 다수',
    meshIssue && '메시 이상',
    noteManual && '요청사항 입력',
  ].filter(Boolean).join(' · ')

  return (
    <div style={{border:'1.5px solid #e5e7eb',borderRadius:14,overflow:'hidden',marginBottom:16,background:'#fff'}}>
      {/* 헤더 */}
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'10px 16px',background:'#f9fafb',borderBottom:'1px solid #e5e7eb'}}>
        <div style={{display:'flex',alignItems:'center',gap:8}}>
          <span style={{background:'#2563eb',color:'#fff',borderRadius:'50%',width:22,height:22,display:'flex',alignItems:'center',justifyContent:'center',fontSize:12,fontWeight:700,flexShrink:0}}>{idx+1}</span>
          <span style={{fontWeight:600,fontSize:13,maxWidth:220,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{item.file.name}</span>
        </div>
        <button onClick={()=>onRemove(item.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#9ca3af',fontSize:18,lineHeight:1,padding:'0 4px'}}>×</button>
      </div>

      {/* 본문 — 폰에서는 미리보기(위) + 설정(아래) 1열로 쌓음 */}
      <div style={{display:'grid',gridTemplateColumns:isMobile?'1fr':(isCAD?'1fr 1fr':'1fr'),gap:0}}>
        {isCAD && (
          <div style={{padding:14,borderRight:isMobile?'none':'1px solid #e5e7eb',borderBottom:isMobile?'1px solid #e5e7eb':'none'}}>
            <STLViewer height={220} file={item.file} meshCfg={meshCfg} onAnalyzed={info=>{
              onChange(item.id,'vol',info.volume)
              onChange(item.id,'surfaceArea',info.surfaceArea as any)
              onChange(item.id,'sizeX',info.x); onChange(item.id,'sizeY',info.y); onChange(item.id,'sizeZ',info.z)
              onChange(item.id,'objectCount',info.objectCount as any)
              onChange(item.id,'warnings',info.warnings as any)
            }}/>
          </div>
        )}

        <div style={{padding:14}}>
          {/* 출력 방식 */}
          <div style={{marginBottom:12}}>
            <div style={{fontSize:11,fontWeight:700,color:'#374151',textTransform:'uppercase' as const,letterSpacing:'.4px',marginBottom:6}}>출력 방식</div>
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:5}}>
              {enabledMethods.map(([k, m])=>(
                <button key={k} onClick={()=>updMethod(k)} style={{
                  border:item.method===k?'2px solid #2563eb':'1px solid #e5e7eb',
                  borderRadius:7,padding:'6px 8px',cursor:'pointer',textAlign:'left',
                  background:item.method===k?'#eff6ff':'#fafafa',transition:'all .12s'}}>
                  <div style={{fontSize:12,fontWeight:700,color:item.method===k?'#2563eb':'#1a1a1a'}}>{m.label}</div>
                  <div style={{fontSize:10,color:item.method===k?'#3b82f6':'#9ca3af',marginTop:1}}>{m.sub}</div>
                </button>
              ))}
            </div>
          </div>

          {/* 소재 / 색상 / 품질 / 수량 — 옵션이 1개면 고정 표시 */}
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,marginBottom:10}}>
            <div style={S.grp}>
              <label style={S.lbl}>소재</label>
              {materials.length>1 ? (
                <select value={item.material} onChange={e=>updMaterial(e.target.value)} style={{...S.inp,fontSize:12}}>
                  {materials.map(m=><option key={m.name}>{m.name}</option>)}
                </select>
              ) : <Fixed text={item.material} />}
            </div>
            <div style={S.grp}>
              <label style={S.lbl}>색상</label>
              {colors.length>1 ? (
                <select value={item.color} onChange={e=>onChange(item.id,'color',e.target.value)} style={{...S.inp,fontSize:12}}>
                  {colors.map(v=><option key={v}>{v}</option>)}
                </select>
              ) : <Fixed text={item.color} />}
            </div>
            <div style={S.grp}>
              <label style={S.lbl}>품질</label>
              {qualities.length>1 ? (
                <select value={item.quality} onChange={e=>{
                  const q = qualities.find(x=>x.name===e.target.value)
                  onChange(item.id,'quality',e.target.value); onChange(item.id,'factor',q?.factor||1.0); onChange(item.id,'infill',q?.infill??100)
                }} style={{...S.inp,fontSize:12}}>
                  {qualities.map(q=><option key={q.name}>{q.name}</option>)}
                </select>
              ) : <Fixed text={item.quality} />}
            </div>
            <div style={S.grp}>
              <label style={S.lbl}>수량</label>
              <input type="number" min={1} max={9999} value={item.qty}
                onChange={e=>onChange(item.id,'qty',Math.max(1,parseInt(e.target.value)||1))}
                style={{...S.inp,fontSize:12}}/>
            </div>
          </div>

          {/* 파일별 요청 사항 */}
          <div style={{...S.grp,marginBottom:10}}>
            <label style={S.lbl}>요청 사항</label>
            <textarea value={item.note} onChange={e=>onChange(item.id,'note',e.target.value)}
              placeholder="납기요청, 특이사항 등이 있을경우 입력하세요. 요청사항이 입력되면 자동 견적에서 담당자 견적으로 변경됩니다."
              style={{...S.inp,fontSize:12,minHeight:54,resize:'vertical'}}/>
          </div>

          {/* 경고 (담당자 견적 필요 사유) — 확인만 시켜줄 뿐 다음 단계 진행은 막지 않음 */}
          {overSize && (
            <div style={{marginBottom:8,padding:'8px 12px',background:'#fef2f2',border:'1px solid #fca5a5',borderRadius:8,fontSize:12,color:'#b91c1c',fontWeight:600}}>
              출력 가능 사이즈를 초과합니다.
            </div>
          )}
          {multiObject && (
            <div style={{marginBottom:8,padding:'8px 12px',background:'#fffbeb',border:'1px solid #fcd34d',borderRadius:8,fontSize:12,color:'#92400e',fontWeight:600}}>
              개체가 1개가 아닙니다. (이 파일에서 {item.objectCount}개의 개체가 감지되었습니다.)
            </div>
          )}
          {meshIssue && (
            <div style={{marginBottom:8,padding:'8px 12px',background:'#fef2f2',border:'1px solid #fca5a5',borderRadius:8,fontSize:12,color:'#b91c1c',fontWeight:600}}>
              메시 이상이 감지되었습니다. (구멍 또는 뒤집힌 면 — 출력이 어려울 수 있습니다)
            </div>
          )}
          {thinWall && (
            <div style={{marginBottom:8,padding:'8px 12px',background:'#fffbeb',border:'1px solid #fcd34d',borderRadius:8,fontSize:12,color:'#92400e',fontWeight:600}}>
              벽 두께가 얇은 부분이 있을 수 있습니다. (출력 중 파손 가능성 — 참고용)
            </div>
          )}

          {manualQuote && (
            <div style={{marginBottom:8,padding:'8px 12px',background:'#eff6ff',border:'1px solid #bfdbfe',borderRadius:8,fontSize:12,color:'#1e40af',fontWeight:600,lineHeight:1.6}}>
              {manualReasons} 사유로 자동 견적 대신 담당자 견적으로 진행됩니다. (다음 단계 진행은 그대로 가능합니다)
            </div>
          )}
          {/* 예상 금액 */}
          <div style={{background: manualQuote ? '#eff6ff' : '#f0fdf4',borderRadius:8,padding:'8px 12px',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <span style={{fontSize:11,color:'#6b7280'}}>예상 금액 (VAT 별도)</span>
            <span style={{fontSize:15,fontWeight:800,color: manualQuote ? '#2563eb' : '#15803d'}}>{manualQuote ? '담당자 견적' : (item.vol?krw(price):'담당자 산출')}</span>
          </div>
          {item.minPrice > 0 && (
            <div style={{marginTop:6,fontSize:11,color:'#6b7280',textAlign:'right'}}>
              이 소재의 최소 견적 금액은 {krw(item.minPrice)} 입니다.
            </div>
          )}
          {hasMax && (
            <div style={{marginTop:6,fontSize:11,color:'#6b7280'}}>
              이 소재의 최대 출력 사이즈: {matCfg!.maxX>0?`X ${matCfg!.maxX}`:'X 무제한'} · {matCfg!.maxY>0?`Y ${matCfg!.maxY}`:'Y 무제한'} · {matCfg!.maxZ>0?`Z ${matCfg!.maxZ}`:'Z 무제한'} (mm)
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── 메인 ──────────────────────────────────────────────
export default function Home() {
  const isMobile = useIsMobile()
  const [step, setStep]       = useState(1)
  const [options, setOptions] = useState<PrintOptions>(defaultSettings())
  const [optLoaded, setOptLoaded] = useState(false)
  const [done, setDone]       = useState<string|null>(null)
  const [loading, setLoading] = useState(false)
  const [customer, setCustomer] = useState<CustomerForm>({name:'',email:'',company:'',phone:'',address:'',addressDetail:''})
  const [items, setItems]     = useState<FileItem[]>([])
  const [drag, setDrag]       = useState(false)
  const [agreePrivacy, setAgreePrivacy]     = useState(false)
  const [agreeMarketing, setAgreeMarketing] = useState(false)
  // 증빙 발행(택일): 발행 안 함 / 현금영수증(소득공제) / 현금영수증(지출증빙) / 세금계산서
  // 지출증빙 현금영수증과 세금계산서는 동일 거래에 이중 발행이 불가하므로 하나만 선택.
  const [receiptType, setReceiptType] = useState<'none'|'cash_income'|'cash_expense'|'tax'>('none')
  const [cashNumber, setCashNumber] = useState('')
  // 세금계산서 발행 정보
  const [taxBizNo, setTaxBizNo]       = useState('')
  const [taxCompany, setTaxCompany]   = useState('')
  const [taxCeo, setTaxCeo]           = useState('')
  const [taxAddr, setTaxAddr]         = useState('')
  const [taxBizType, setTaxBizType]   = useState('')
  const [taxBizItem, setTaxBizItem]   = useState('')
  const [taxEmail, setTaxEmail]       = useState('')
  const [taxLicenseFile, setTaxLicenseFile] = useState<File|null>(null)
  // 세금계산서 입력 방식: 직접 입력(form) 또는 사업자등록증 파일 업로드(file)
  const [taxMode, setTaxMode] = useState<'form'|'file'>('form')
  const [showPrivacyBox, setShowPrivacyBox]     = useState(false)
  const [showMarketingBox, setShowMarketingBox] = useState(false)
  const [agreeRefund, setAgreeRefund] = useState(false)
  const [showRefundBox, setShowRefundBox] = useState(false)
  const [dailyCounts, setDailyCounts] = useState<Record<string, number>>({})
  const [shipTiers, setShipTiers] = useState<ShippingTier[]>([])
  const [freeThreshold, setFreeThreshold] = useState<number>(50000)
  const [meshCfg, setMeshCfg] = useState<MeshCheckCfg>(DEFAULT_MESH_CHECK)
  const fileRef = useRef<HTMLInputElement>(null)

  // ── 설정 로드 (페이지 시작 시) ──
  useEffect(() => {
    fetch(`/api/settings?t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(raw => setOptions(normalizeSettings(raw)))
      .catch(() => setOptions(defaultSettings()))
      .finally(() => setOptLoaded(true))
    // 무게 구간별 배송비 표
    fetch(`/api/settings?key=shipping_tiers&t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(raw => { setShipTiers(normalizeShippingTiers(raw)); setFreeThreshold(freeShipThreshold(raw)) })
      .catch(() => { setShipTiers(normalizeShippingTiers(null)); setFreeThreshold(50000) })
    // 메시 이상 감지 오차 설정(관리자 조정 가능)
    fetch(`/api/settings?key=mesh_check&t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(raw => setMeshCfg(normalizeMeshCheck(raw)))
      .catch(() => setMeshCfg(DEFAULT_MESH_CHECK))
    // 현재 진행 중(배송준비 미만) 방식별 작업 수(혼잡·마감 안내용)
    fetch(`/api/daily-count?t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => setDailyCounts(d.counts || {}))
      .catch(() => setDailyCounts({}))
  }, [])

  // 파일 설정(1단계)·견적 확인(2단계)에 들어갈 때마다 최신 작업 수를 다시 조회
  useEffect(() => {
    if (step !== 1 && step !== 2) return
    fetch(`/api/daily-count?t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => setDailyCounts(d.counts || {}))
      .catch(() => {})
  }, [step])

  const updC = (k: keyof CustomerForm, v: string) => setCustomer(p=>({...p,[k]:v}))

  // 다음(카카오) 우편번호 서비스 — 무료, API 키 불필요
  const loadPostcodeScript = () => new Promise<void>((resolve, reject) => {
    if ((window as any).daum?.Postcode) return resolve()
    const existing = document.getElementById('daum-postcode-script') as HTMLScriptElement | null
    if (existing) { existing.addEventListener('load', () => resolve()); existing.addEventListener('error', () => reject(new Error('load fail'))); return }
    const s = document.createElement('script')
    s.id = 'daum-postcode-script'
    s.src = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js'
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('load fail'))
    document.head.appendChild(s)
  })
  const openPostcode = async () => {
    try {
      await loadPostcodeScript()
      new (window as any).daum.Postcode({
        oncomplete: (data: any) => {
          const addr = data.roadAddress || data.jibunAddress || data.address || ''
          const zone = data.zonecode ? `(${data.zonecode}) ` : ''
          setCustomer(p => ({ ...p, address: zone + addr }))
        },
      }).open()
    } catch {
      alert('주소 검색 서비스를 불러오지 못했습니다. 네트워크 상태를 확인하거나, 주소를 직접 입력해 주세요.')
    }
  }

  const handleFile = (f: File | null) => {
    if (!f) return
    const ext = modelExtOf(f.name)
    if (!MODEL_EXTS.includes(ext)) { alert('STL, STEP(STP) 파일만 업로드 가능합니다.'); return }
    setItems(p => [...p, newFileItem(f, options)])
  }

  const updateItem = (id: string, key: keyof FileItem, val: any) => {
    setItems(p => p.map(it => it.id===id ? {...it,[key]:val} : it))
  }
  const removeItem = (id: string) => setItems(p => p.filter(it => it.id !== id))

  const totalPrice = items.reduce((sum,it)=> sum + (itemIsManualQuote(it, options) ? 0 : linePrice(it, options)), 0)
  // 배송비: 자동 산출 파일들의 추정 무게 합으로 구간 적용. 담당자 견적 등 무게 미상이 있으면 배송비는 담당자 확정.
  const hasManualItem = items.some(it => itemIsManualQuote(it, options) || !it.vol)
  const totalWeightKg = items.reduce((s,it)=> s + (itemIsManualQuote(it, options) ? 0 : itemMassG(it, options)), 0) / 1000
  const shipUnknown = items.length > 0 && hasManualItem
  const freeShip = !shipUnknown && freeThreshold > 0 && totalPrice >= freeThreshold
  const shipFee = shipUnknown ? null : (freeShip ? 0 : shippingForWeight(totalWeightKg, shipTiers))
  // 진행 중 작업 수가 혼잡 기준 이상인 방식(혼잡 안내). 견적서에 포함된 방식만 대상.
  const congestedMethods = Array.from(new Set(items.map(it=>it.method)))
    .filter(mth => {
      const lim = options[mth]?.dailyLimit || 0
      return lim > 0 && (dailyCounts[mth] || 0) >= lim
    })
    .map(mth => METHODS[mth]?.label || mth)

  // 진행 중 작업 수가 마감 기준 이상인 방식(접수 마감)
  const methodClosed = (m: string) => {
    const cap = options[m]?.capacityLimit || 0
    return cap > 0 && (dailyCounts[m] || 0) >= cap
  }
  const closedInCart = Array.from(new Set(items.map(it=>it.method))).filter(methodClosed).map(m=>METHODS[m]?.label||m)

  const submit = async () => {
    if(!customer.name.trim()||!customer.email.trim()){alert('이름과 이메일은 필수입니다.');return}
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim())){alert('이메일 형식이 올바르지 않습니다.');return}
    if(!customer.phone.trim()){alert('연락처는 필수입니다.');return}
    if(!/^0\d{8,10}$/.test(customer.phone.replace(/[^0-9]/g,''))){alert('연락처 형식이 올바르지 않습니다. (예: 010-1234-5678)');return}
    if(!customer.address.trim()){alert('수령 주소는 필수입니다.');return}
    if (!agreePrivacy) { alert('개인정보 수집·이용 동의(필수)에 체크해 주세요.'); return }
    if (!agreeRefund) { alert('취소·교환·환불 정책 확인(필수)에 체크해 주세요.'); return }
    if ((receiptType==='cash_income' || receiptType==='cash_expense') && !cashNumber.trim()) {
      alert(receiptType==='cash_income' ? '현금영수증 발급용 휴대폰번호를 입력해 주세요.' : '현금영수증 발급용 사업자등록번호를 입력해 주세요.'); return
    }
    if (receiptType==='tax') {
      if (taxMode==='file') {
        if (!taxLicenseFile) { alert('사업자등록증 파일을 첨부하거나 "직접 입력"을 선택해 주세요.'); return }
      } else {
        if (!taxBizNo.trim()||!taxCompany.trim()||!taxCeo.trim()||!taxAddr.trim()||!taxBizType.trim()||!taxBizItem.trim()||!taxEmail.trim()) {
          alert('세금계산서 발행 정보를 모두 입력해 주세요. (또는 "사업자등록증 파일 업로드"를 선택해 첨부)'); return
        }
      }
    }
    const closedItem = items.find(it => methodClosed(it.method))
    if (closedItem) { alert(`현재 ${METHODS[closedItem.method]?.label || closedItem.method} 방식은 작업량이 많아 접수가 마감되었습니다. 다른 방식을 선택하시거나 잠시 후 다시 시도해 주세요.`); return }
    setLoading(true)
    try {
      const primary = items[0]
      const totalSupply = items.reduce((s,it)=> s + (it.vol ? linePrice(it, options) : 0), 0)
      // 파일별 사양 + 요청사항을 하나의 note로도 합침(목록/하위호환)
      const finalNote = items.map((it,i)=>{
        const base = `[파일${i+1}: ${it.file.name} / ${METHODS[it.method]?.label||it.method} / ${it.material} / ${it.color} / ${it.quality} / ${it.qty}개]`
        return it.note.trim() ? `${base}\n  └ 요청: ${it.note.trim()}` : base
      }).join('\n')

      // 모든 파일 정보 전송
      const filesPayload = items.map(it => {
        const manual = itemIsManualQuote(it, options)
        return {
          fileName: it.file.name,
          method: it.method, material: it.material, color: it.color, quality: it.quality,
          qty: it.qty, vol: it.vol || 0,
          sizeX: it.sizeX||0, sizeY: it.sizeY||0, sizeZ: it.sizeZ||0,
          note: it.note || '',
          price: (manual || !it.vol) ? null : linePrice(it, options),
          manualReview: manual,
          objectCount: it.objectCount,
          surfaceArea: it.surfaceArea,
          warnings: it.warnings || [],
          calc: (manual || !it.vol) ? null : calcDetail(it, options),
        }
      })

      // 사업자등록증 파일이 있으면 업로드용 경로를 미리 생성(접수와 함께 billing에 기록)
      let licensePath: string | null = null
      let licenseName: string | null = null
      if (receiptType==='tax' && taxLicenseFile) {
        const ext = (taxLicenseFile.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g,'')
        licensePath = `biz-license/${Date.now()}-${Math.random().toString(36).slice(2,8)}.${ext || 'bin'}`
        licenseName = taxLicenseFile.name
      }

      const payload = {
        name: customer.name, email: customer.email,
        company: customer.company, phone: customer.phone,
        address: [customer.address, customer.addressDetail].filter(s=>s&&s.trim()).join(' '),
        note: finalNote,
        method: primary.method, material: primary.material,
        color: primary.color, quality: primary.quality,
        qty: primary.qty, vol: primary.vol || 0,
        auto_price: totalSupply,
        sizeX: primary.sizeX||0, sizeY: primary.sizeY||0, sizeZ: primary.sizeZ||0,
        fileName: primary.file.name,
        files: filesPayload,
        privacy_consent: true,
        marketing_consent: agreeMarketing,
        billing: {
          cashReceipt: receiptType==='cash_income' || receiptType==='cash_expense',
          taxInvoice: receiptType==='tax',
          refundPolicyConfirmed: agreeRefund,
          cash: (receiptType==='cash_income' || receiptType==='cash_expense')
            ? { purpose: receiptType==='cash_expense' ? 'expense' : 'income', number: cashNumber.trim() }
            : null,
          tax: receiptType==='tax' ? {
            bizNo: taxBizNo.trim(), company: taxCompany.trim(), ceo: taxCeo.trim(),
            address: taxAddr.trim(), bizType: taxBizType.trim(), bizItem: taxBizItem.trim(),
            email: taxEmail.trim(), licensePath, licenseName,
          } : null,
        },
      }
      const res = await fetch('/api/quotes', {
        method: 'POST', headers: { 'Content-Type':'application/json' },
        body: JSON.stringify(payload),
      })
      if (res.status === 429) {
        const j = await res.json().catch(()=>({}))
        alert(j.error || '금일 견적 접수가 마감되었습니다. 내일 다시 시도해 주세요.')
        setLoading(false)
        return
      }
      const json = await res.json()
      if (!json.ok) throw new Error(json.error)

      // 파일별 업로드 (경로 배열과 items 순서 일치)
      const paths: string[] = json.storage_paths && json.storage_paths.length
        ? json.storage_paths
        : (json.storage_path ? [json.storage_path] : [])
      if (paths.length) {
        const { createClient } = await import('@supabase/supabase-js')
        const supabase = createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
        )
        // 파일 여러 개를 동시에 업로드(순차 → 병렬로 시간 단축)
        await Promise.all(
          items.map((it, i) => {
            if (it.file && paths[i]) {
              return supabase.storage.from('quote-files')
                .upload(paths[i], it.file, { upsert:false })
                .then(({ error: upErr }) => { if (upErr) console.error(`파일${i+1} 업로드 실패:`, upErr.message) })
            }
            return Promise.resolve()
          })
        )
      }
      // 사업자등록증 사본 업로드(선택)
      if (receiptType==='tax' && taxLicenseFile && licensePath) {
        const { createClient } = await import('@supabase/supabase-js')
        const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
        const { error: licErr } = await sb.storage.from('quote-files').upload(licensePath, taxLicenseFile, { upsert:false })
        if (licErr) console.error('사업자등록증 업로드 실패:', licErr.message)
      }
      setDone(json.quote_no)
    } catch(e:any) { alert('오류: '+e.message) }
    finally { setLoading(false) }
  }

  const STEP_LABELS = ['파일 업로드 & 출력 설정','견적 확인','고객 정보']
  const STEP_LABELS_SHORT = ['파일 & 설정','견적 확인','고객 정보']

  // 설정 로드 중 스피너
  if (!optLoaded) return (
    <div style={S.wrap}>
      <Logo/>
      <div style={{ textAlign:'center', padding:'60px 0', color:'#9ca3af' }}>
        <div style={{ fontSize:14 }}>옵션 정보를 불러오는 중...</div>
      </div>
    </div>
  )

  if (done) return (
    <div style={S.wrap}><Logo/>
      <div style={S.card}><div style={{...S.body,textAlign:'center',padding:'52px 28px'}}>
        <h2 style={{fontSize:22,fontWeight:700,marginBottom:10}}>견적 요청이 접수되었습니다!</h2>
        <p style={{color:'#6b7280',lineHeight:1.8,marginBottom:28}}>
          <b>{customer.email}</b>으로 접수 확인 메일을 발송했습니다.<br/>
          담당자 검토 후 <b>1~2 영업일 이내</b> 최종 견적을 안내드립니다.<br/>
          <span style={{fontSize:13,color:'#9ca3af'}}>견적 번호: {done}</span>
        </p>
        <button style={S.sBtn} onClick={()=>{setDone(null);setStep(1);setCustomer({name:'',email:'',company:'',phone:'',address:'',addressDetail:''});setItems([]);setAgreePrivacy(false);setAgreeMarketing(false);setReceiptType('none');setCashNumber('');setTaxBizNo('');setTaxCompany('');setTaxCeo('');setTaxAddr('');setTaxBizType('');setTaxBizItem('');setTaxEmail('');setTaxLicenseFile(null);setTaxMode('form')}}>새 견적 요청</button>
      </div></div>
    </div>
  )

  return (
    <div style={S.wrap}><Logo/>
      <div style={S.card}>
        {/* 진행 단계 — 폰에서는 축소 + 줄임 라벨로 잘림 방지 */}
        <div style={{display:'flex',alignItems:'center',padding:isMobile?'13px 10px':'16px 24px',background:'#f9fafb',borderBottom:'1px solid #e5e7eb',overflow:'hidden'}}>
          {(isMobile?STEP_LABELS_SHORT:STEP_LABELS).map((s,i)=>(
            <div key={i} style={{display:'flex',alignItems:'center',flex:i<STEP_LABELS.length-1?1:undefined,minWidth:0}}>
              <div style={{display:'flex',alignItems:'center',gap:isMobile?5:7,flexShrink:0}}>
                <div style={{width:isMobile?22:24,height:isMobile?22:24,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:700,flexShrink:0,
                  background:step>i+1?'#16a34a':step===i+1?'#2563eb':'#fff',
                  border:`2px solid ${step>i+1?'#16a34a':step===i+1?'#2563eb':'#d1d5db'}`,
                  color:step>i+1||step===i+1?'#fff':'#9ca3af'}}>
                  {i+1}
                </div>
                <span style={{fontSize:isMobile?11:12,whiteSpace:'nowrap',color:step===i+1?'#1a1a1a':'#9ca3af',fontWeight:step===i+1?600:400}}>{s}</span>
              </div>
              {i<STEP_LABELS.length-1&&<div style={{flex:1,height:1,background:'#d1d5db',margin:isMobile?'0 5px':'0 8px',minWidth:6}}/>}
            </div>
          ))}
        </div>

        <div style={{...S.body,padding:isMobile?'18px 14px':'24px 24px'}}>

          {/* ── STEP 1 ── */}
          {/* ── STEP 3: 고객 정보 ── */}
          {step===3&&<>
            <p style={{color:'#6b7280',marginBottom:20,fontSize:13}}>견적 요청자 정보를 입력하고 제출해 주세요.</p>
            <div style={{display:'grid',gridTemplateColumns:isMobile?'1fr':'1fr 1fr',gap:14,marginBottom:14}}>
              <div style={S.grp}><label style={S.lbl}>이름 *</label><input type="text" value={customer.name} onChange={e=>updC('name',e.target.value)} placeholder="홍길동" style={S.inp}/></div>
              <div style={S.grp}><label style={S.lbl}>이메일 *</label><input type="email" value={customer.email} onChange={e=>updC('email',e.target.value)} placeholder="example@mail.com" style={S.inp}/></div>
              <div style={S.grp}><label style={S.lbl}>업체명</label><input type="text" value={customer.company} onChange={e=>updC('company',e.target.value)} placeholder="(주)○○ (미입력 시 개인으로 처리)" style={S.inp}/></div>
              <div style={S.grp}><label style={S.lbl}>연락처 *</label><input type="tel" value={customer.phone} onChange={e=>updC('phone',e.target.value)} placeholder="010-0000-0000" style={S.inp}/></div>
            </div>
            <div style={{...S.grp,marginBottom:16}}>
              <label style={S.lbl}>수령 주소 *</label>
              <div style={{display:'flex',gap:8}}>
                <input type="text" value={customer.address} onChange={e=>updC('address',e.target.value)}
                  placeholder="주소 검색을 눌러 입력하세요" style={{...S.inp,flex:1,minWidth:0}}/>
                <button type="button" onClick={openPostcode}
                  style={{...S.btn,background:'#374151',color:'#fff',flexShrink:0,padding:'9px 16px'}}>주소 검색</button>
              </div>
              <input type="text" value={customer.addressDetail} onChange={e=>updC('addressDetail',e.target.value)}
                placeholder="상세주소 (동·호수 등)" style={{...S.inp,marginTop:8}}/>
            </div>

            {/* 개인정보 수집·이용 동의 */}
            <div style={{border:'1px solid #e5e7eb',borderRadius:10,padding:'12px 14px',marginBottom:10}}>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}>
                <label style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:13,fontWeight:600}}>
                  <input type="checkbox" checked={agreePrivacy} onChange={e=>setAgreePrivacy(e.target.checked)}
                    style={{width:17,height:17,accentColor:'#2563eb',cursor:'pointer'}}/>
                  <span><span style={{color:'#dc2626'}}>[필수]</span> 개인정보 수집·이용에 동의합니다.</span>
                </label>
                <button type="button" onClick={()=>setShowPrivacyBox(v=>!v)}
                  style={{background:'none',border:'none',color:'#2563eb',fontSize:12,cursor:'pointer',whiteSpace:'nowrap'}}>
                  {showPrivacyBox?'접기':'자세히'}
                </button>
              </div>
              {showPrivacyBox && (
                <div style={{marginTop:10,padding:'10px 12px',background:'#f9fafb',borderRadius:8,fontSize:12,color:'#4b5563',lineHeight:1.7}}>
                  <div><b>· 수집·이용 목적:</b> 3D 프린팅 견적 상담, 제작 및 출력물 배송, 견적 진행 안내(이메일·문자) 발송</div>
                  <div><b>· 수집 항목:</b> 이름, 이메일, 연락처, 업체명, 수령(배송) 주소, 업로드한 3D 모델 파일 및 견적 정보</div>
                  <div><b>· 보유·이용 기간:</b> 견적 요청일로부터 {RETENTION_MONTHS}개월 (기간 경과 또는 목적 달성 시 지체 없이 파기). 단, 관계 법령에 따라 보존이 필요한 경우 해당 기간 동안 보관합니다.</div>
                  <div><b>· 동의 거부 권리:</b> 동의를 거부할 권리가 있으며, 거부 시 견적 서비스 이용이 제한될 수 있습니다.</div>
                  <div style={{marginTop:6}}><a href="/privacy" target="_blank" rel="noopener noreferrer" style={{color:'#2563eb',textDecoration:'underline'}}>개인정보처리방침 전문 보기</a></div>
                </div>
              )}
            </div>

            {/* 광고·마케팅 활용 동의 (선택) */}
            <div style={{border:'1px solid #e5e7eb',borderRadius:10,padding:'12px 14px',marginBottom:20}}>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}>
                <label style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:13,fontWeight:600}}>
                  <input type="checkbox" checked={agreeMarketing} onChange={e=>setAgreeMarketing(e.target.checked)}
                    style={{width:17,height:17,accentColor:'#2563eb',cursor:'pointer'}}/>
                  <span><span style={{color:'#6b7280'}}>[선택]</span> 광고·마케팅 활용에 동의합니다.</span>
                </label>
                <button type="button" onClick={()=>setShowMarketingBox(v=>!v)}
                  style={{background:'none',border:'none',color:'#2563eb',fontSize:12,cursor:'pointer',whiteSpace:'nowrap'}}>
                  {showMarketingBox?'접기':'자세히'}
                </button>
              </div>
              {showMarketingBox && (
                <div style={{marginTop:10,padding:'10px 12px',background:'#f9fafb',borderRadius:8,fontSize:12,color:'#4b5563',lineHeight:1.7}}>
                  <div><b>· 목적:</b> 신제품·할인·이벤트 등 광고성 정보 안내(이메일·문자), 작업 내용(제작물)을 자사 광고·홍보에 활용</div>
                  <div><b>· 항목:</b> 이름, 작업 내용(사진)</div>
                  <div><b>· 보유·이용 기간:</b> 동의 철회 시까지 (최대 견적 정보 보유기간과 동일)</div>
                  <div><b>· 미동의하셔도 견적 서비스 이용에는 제한이 없습니다.</b></div>
                </div>
              )}
            </div>

            {/* 취소·교환·환불 규정 확인 (필수) */}
            <div style={{border:`1px solid ${agreeRefund?'#e5e7eb':'#fca5a5'}`,borderRadius:10,padding:'12px 14px',marginBottom:20}}>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}>
                <label style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:13,fontWeight:600}}>
                  <input type="checkbox" checked={agreeRefund} onChange={e=>setAgreeRefund(e.target.checked)}
                    style={{width:17,height:17,accentColor:'#2563eb',cursor:'pointer'}}/>
                  <span><span style={{color:'#dc2626'}}>[필수]</span> 취소·교환·환불 정책을 확인하였습니다.</span>
                </label>
                <button type="button" onClick={()=>setShowRefundBox(v=>!v)}
                  style={{background:'none',border:'none',color:'#2563eb',fontSize:12,cursor:'pointer',whiteSpace:'nowrap'}}>
                  {showRefundBox?'접기':'자세히'}
                </button>
              </div>
              {showRefundBox && (
                <div style={{marginTop:10,padding:'10px 12px',background:'#f9fafb',borderRadius:8,fontSize:12,color:'#4b5563',lineHeight:1.8}}>
                  <div><b>· 주문 제작 상품 안내:</b> 고객 파일 기반 맞춤 출력 상품으로, <b>제작 착수 후에는 단순 변심에 의한 취소·환불이 제한</b>될 수 있습니다.</div>
                  <div><b>· 제작 착수 전:</b> 취소 및 전액 환불이 가능합니다.</div>
                  <div><b>· 판매자 귀책(출력 불량·파손·오제작):</b> 재제작 또는 환불해 드립니다.</div>
                  <div><b>· 고객 제공 파일의 오류·결함</b>으로 인한 결과물은 교환·환불이 어려울 수 있습니다.</div>
                  <div style={{marginTop:6}}>자세한 내용은 <a href="/refund-policy" target="_blank" rel="noopener noreferrer" style={{color:'#2563eb',textDecoration:'underline',fontWeight:600}}>취소·교환·환불 정책 전문 보기</a>에서 확인하실 수 있습니다.</div>
                </div>
              )}
            </div>

            {/* 증빙 발행 (택일) */}
            <div style={{border:'1px solid #e5e7eb',borderRadius:10,padding:'12px 14px',marginBottom:20}}>
              <div style={{fontSize:12,fontWeight:700,color:'#374151',marginBottom:4}}>증빙 발행 (선택)</div>
              <div style={{fontSize:12,color:'#9ca3af',marginBottom:10}}>아래 중 하나만 선택할 수 있습니다. (지출증빙용 현금영수증과 세금계산서는 중복 발행이 불가합니다.)</div>
              <div style={{display:'grid',gap:6}}>
                {([
                  ['none','발행 안 함'],
                  ['cash_income','현금영수증 — 소득공제용 (개인)'],
                  ['cash_expense','현금영수증 — 지출증빙용 (사업자)'],
                  ['tax','세금계산서 (사업자)'],
                ] as ['none'|'cash_income'|'cash_expense'|'tax', string][]).map(([val,label])=>(
                  <label key={val} style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:13}}>
                    <input type="radio" name="receiptType" checked={receiptType===val} onChange={()=>setReceiptType(val)}
                      style={{width:16,height:16,accentColor:'#2563eb',cursor:'pointer'}}/>
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              {(receiptType==='cash_income' || receiptType==='cash_expense') && (
                <div style={{margin:'10px 0 0 25px',padding:'12px 14px',background:'#f9fafb',borderRadius:8}}>
                  <label style={{display:'block',fontSize:12,color:'#6b7280',marginBottom:4}}>
                    {receiptType==='cash_income' ? '현금영수증 발급용 휴대폰번호' : '현금영수증 발급용 사업자등록번호'}
                  </label>
                  <input value={cashNumber} onChange={e=>setCashNumber(e.target.value)}
                    placeholder={receiptType==='cash_income' ? "'-' 없이 숫자만" : "사업자등록번호 10자리"}
                    style={{width:'100%',padding:'9px 11px',border:'1px solid #d1d5db',borderRadius:7,fontSize:13}}/>
                </div>
              )}

              {receiptType==='tax' && (
                <div style={{margin:'10px 0 0 25px',padding:'12px 14px',background:'#f9fafb',borderRadius:8,display:'grid',gap:10}}>
                  <div style={{fontSize:12,color:'#6b7280'}}>아래 중 한 가지 방법으로 진행해 주세요. 별도 연락 없이 발행해 드립니다.</div>
                  <div style={{display:'flex',gap:16,fontSize:13}}>
                    <label style={{display:'flex',alignItems:'center',gap:6,cursor:'pointer'}}>
                      <input type="radio" name="taxMode" checked={taxMode==='form'} onChange={()=>setTaxMode('form')} style={{accentColor:'#2563eb'}}/>
                      <span>직접 입력</span>
                    </label>
                    <label style={{display:'flex',alignItems:'center',gap:6,cursor:'pointer'}}>
                      <input type="radio" name="taxMode" checked={taxMode==='file'} onChange={()=>setTaxMode('file')} style={{accentColor:'#2563eb'}}/>
                      <span>사업자등록증 파일 업로드</span>
                    </label>
                  </div>

                  {taxMode==='form' && (([
                    ['사업자등록번호', taxBizNo, setTaxBizNo, '숫자 10자리'],
                    ['상호(사업자명)', taxCompany, setTaxCompany, '사업자등록증상 상호'],
                    ['대표자명', taxCeo, setTaxCeo, ''],
                    ['사업장 주소', taxAddr, setTaxAddr, ''],
                    ['업태', taxBizType, setTaxBizType, '예: 제조업'],
                    ['종목', taxBizItem, setTaxBizItem, '예: 3D프린팅'],
                    ['계산서 수신 이메일', taxEmail, setTaxEmail, '세금계산서를 받을 이메일'],
                  ] as [string,string,(v:string)=>void,string][]).map(([label,val,setter,ph])=>(
                    <div key={label}>
                      <label style={{display:'block',fontSize:12,color:'#6b7280',marginBottom:4}}>{label}</label>
                      <input value={val} onChange={e=>setter(e.target.value)} placeholder={ph}
                        style={{width:'100%',padding:'9px 11px',border:'1px solid #d1d5db',borderRadius:7,fontSize:13}}/>
                    </div>
                  )))}

                  {taxMode==='file' && (
                    <div>
                      <label style={{display:'block',fontSize:12,color:'#6b7280',marginBottom:4}}>사업자등록증 사본 <span style={{color:'#9ca3af'}}>(이미지 또는 PDF)</span></label>
                      <input type="file" accept="image/*,.pdf" onChange={e=>setTaxLicenseFile(e.target.files?.[0]||null)}
                        style={{fontSize:12,width:'100%'}}/>
                      {taxLicenseFile
                        ? <div style={{fontSize:12,color:'#16a34a',marginTop:4}}>첨부됨: {taxLicenseFile.name}</div>
                        : <div style={{fontSize:12,color:'#9ca3af',marginTop:4}}>사업자등록증을 첨부하시면 위 정보 입력은 생략하셔도 됩니다.</div>}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={{display:'flex',justifyContent:'space-between'}}>
              <button style={S.sBtn} onClick={()=>setStep(2)}>← 이전</button>
              <button style={{...S.btn,background:(loading||!agreePrivacy||!agreeRefund)?'#9ca3af':'#16a34a',color:'#fff',cursor:loading?'wait':((!agreePrivacy||!agreeRefund)?'not-allowed':'pointer')}} onClick={submit} disabled={loading||!agreePrivacy||!agreeRefund}>
                {loading?'제출 중...':'견적 요청 제출'}
              </button>
            </div>
          </>}

          {/* ── STEP 1: 파일 업로드 & 출력 설정 ── */}
          {step===1&&<>
            <p style={{color:'#6b7280',marginBottom:16,fontSize:13}}>출력할 파일을 업로드하고 각 파일의 출력 설정을 선택해 주세요.</p>
            <input ref={fileRef} type="file" accept={isMobile?undefined:'.stl,.stp,.step'} style={{display:'none'}} onChange={e=>{handleFile(e.target.files?.[0]||null);if(fileRef.current)fileRef.current.value=''}}/>
            <div
              onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)}
              onDrop={e=>{e.preventDefault();setDrag(false);handleFile(e.dataTransfer.files[0])}}
              style={{border:`2px dashed ${drag?'#2563eb':'#d1d5db'}`,borderRadius:12,padding:'20px',
                background:drag?'#eff6ff':'#f9fafb',transition:'all .15s',marginBottom:10}}>
              <div style={{display:'flex',alignItems:'center',gap:16,flexWrap:'wrap'}}>
                <div style={{flex:1,minWidth:200}}>
                  <div style={{fontWeight:600,fontSize:14,marginBottom:3}}>파일을 이 영역에 드래그 하거나</div>
                  <div style={{fontSize:12,color:'#6b7280'}}>STL · STEP(STP) 파일 지원</div>
                </div>
                <button onClick={()=>fileRef.current?.click()}
                  style={{...S.btn,background:'#2563eb',color:'#fff',flexShrink:0,fontSize:13}}>
                  + 파일 선택
                </button>
              </div>
            </div>
            {items.length===0&&(
              <div style={{textAlign:'center',padding:'32px 0',color:'#9ca3af',fontSize:13}}>
                업로드된 파일이 없습니다.
              </div>
            )}
            {items.map((item,idx)=>(
              <FileItemCard key={item.id} item={item} idx={idx} options={options} meshCfg={meshCfg} onChange={updateItem} onRemove={removeItem} isMobile={isMobile}/>
            ))}
            {items.length>0&&(
              <div style={{display:'flex',justifyContent:'flex-end',marginTop:8}}>
                <button style={{...S.btn,background:'#2563eb',color:'#fff'}} onClick={()=>setStep(2)}>견적 확인 →</button>
              </div>
            )}
          </>}

          {/* ── STEP 2: 견적 확인 ── */}
          {step===2&&<>
            <p style={{color:'#6b7280',marginBottom:16,fontSize:13}}>견적 내용을 확인하고 다음 단계로 진행해 주세요.</p>
            {closedInCart.length>0 && (
              <div style={{padding:'12px 14px',background:'#fef2f2',border:'1px solid #fca5a5',borderRadius:10,fontSize:13,color:'#b91c1c',marginBottom:14,lineHeight:1.6}}>
                현재 <b>{closedInCart.join(', ')}</b> 방식은 작업량이 많아 접수가 마감되었습니다. 이전 단계에서 다른 방식을 선택해 주시거나, 잠시 후 다시 시도해 주세요.
              </div>
            )}
            {congestedMethods.length>0 && (
              <div style={{display:'flex',gap:10,padding:'12px 14px',background:'#fffbeb',border:'1px solid #fcd34d',borderRadius:10,fontSize:13,color:'#92400e',marginBottom:14,alignItems:'flex-start'}}>
                <span></span><span>현재 작업 대기가 많아 작업 소요에 시간이 더 소요될 수 있습니다{congestedMethods.length>0?` (${congestedMethods.join(', ')})`:''}. 접수는 정상적으로 진행됩니다.</span>
              </div>
            )}
            {items.map((item,idx)=>(
              <div key={item.id} style={{border:'1px solid #e5e7eb',borderRadius:10,padding:'12px 16px',marginBottom:10}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
                  <div style={{display:'flex',alignItems:'center',gap:7}}>
                    <span style={{background:'#2563eb',color:'#fff',borderRadius:'50%',width:20,height:20,display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:700}}>{idx+1}</span>
                    <span style={{fontWeight:600,fontSize:13}}>{item.file.name}</span>
                  </div>
                  <span style={{fontSize:15,fontWeight:800,color: itemIsManualQuote(item,options)?'#2563eb':'#15803d'}}>{itemIsManualQuote(item,options) ? '담당자 견적' : (item.vol?krw(linePrice(item, options)):'담당자 산출')}</span>
                </div>
                <div style={{display:'grid',gridTemplateColumns:isMobile?'repeat(2,1fr)':'repeat(4,1fr)',gap:6}}>
                  {[['방식',METHODS[item.method]?.label||item.method],['소재',item.material],['색상',item.color],['수량',item.qty+'개'],
                    ['품질',item.quality],
                    ...(item.sizeX!=null?[['크기',`${item.sizeX}×${item.sizeY}×${item.sizeZ}mm`]]:[] as [string,string][]),
                    ...(item.vol!=null?[['부피',item.vol+'㎤']]:[] as [string,string][]),
                  ].map(([l,v])=>(
                    <div key={l} style={{background:'#f9fafb',borderRadius:6,padding:'6px 8px'}}>
                      <div style={{fontSize:10,color:'#9ca3af',marginBottom:1,fontWeight:600,textTransform:'uppercase' as const}}>{l}</div>
                      <div style={{fontSize:12,fontWeight:600}}>{v}</div>
                    </div>
                  ))}
                </div>
                {item.note.trim()&&<div style={{marginTop:8,fontSize:12,color:'#6b7280'}}>요청사항: {item.note}</div>}
                <div style={{marginTop:8,fontSize:12,color:'#6b7280'}}>예상 납기: <b>{calcDays(item.method,item.qty)}</b> (영업일 기준)</div>
              </div>
            ))}

            {(() => { const b = priceBreakdown(totalPrice, shipUnknown ? 0 : (shipFee ?? 0)); return (
              <div style={{background:'#eff6ff',borderRadius:10,padding:'14px 16px',marginBottom:14}}>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:'#374151',marginBottom:6}}>
                  <span>공급가 {items.length>1?'(전체 합계)':''}</span><span>{krw(b.supply)}</span>
                </div>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:'#374151',marginBottom:6}}>
                  <span>부가세 (10%)</span><span>{krw(b.vat)}</span>
                </div>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:'#374151',marginBottom:8,paddingBottom:8,borderBottom:'1px solid #bfdbfe'}}>
                  <span>배송비 {!shipUnknown && totalWeightKg>0 ? `(약 ${totalWeightKg.toFixed(1)}kg)` : ''}</span>
                  <span>{shipUnknown ? '담당자 확정' : (freeShip ? '무료' : krw(b.shipping))}</span>
                </div>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                  <span style={{fontWeight:700,fontSize:14}}>합계 (VAT·배송비 포함)</span>
                  <span style={{fontSize:20,fontWeight:800,color:'#2563eb'}}>{shipUnknown ? '담당자 확인 필요' : krw(b.total)}</span>
                </div>
                <div style={{marginTop:6,fontSize:11,color:'#6b7280',textAlign:'right'}}>{shipUnknown ? '무게 확정 후 배송비가 산정됩니다' : (freeShip ? `공급가 ${krw(freeThreshold)} 이상으로 배송비가 무료입니다` : '무게 구간에 따라 배송비가 산정됩니다')}</div>
                {freeThreshold > 0 && !freeShip && (
                  <div style={{marginTop:4,fontSize:11,color:'#2563eb',textAlign:'right',fontWeight:600}}>공급가 {krw(freeThreshold)} 이상 시 배송비 무료</div>
                )}
              </div>
            )})()}

            <div style={{display:'flex',gap:10,padding:'11px 14px',background:'#fffbeb',border:'1px solid #fcd34d',borderRadius:10,fontSize:13,color:'#92400e',marginBottom:20,alignItems:'flex-start'}}>
              <span></span><span>위 금액은 자동 계산 예상 견적입니다. 담당자 검토 후 <b>확정 견적을 이메일로 안내</b>드립니다.</span>
            </div>

            <div style={{display:'flex',justifyContent:'space-between'}}>
              <button style={S.sBtn} onClick={()=>setStep(1)}>← 이전</button>
              <button style={{...S.btn,background:closedInCart.length>0?'#9ca3af':'#2563eb',color:'#fff',cursor:closedInCart.length>0?'not-allowed':'pointer'}}
                disabled={closedInCart.length>0}
                onClick={()=>{
                  const closedItem = items.find(it => methodClosed(it.method))
                  if(closedItem){alert(`현재 ${METHODS[closedItem.method]?.label || closedItem.method} 방식은 작업량이 많아 접수가 마감되었습니다.\n이전 단계에서 다른 방식을 선택해 주세요.`);return}
                  setStep(3)
                }}>다음 단계 →</button>
            </div>
          </>}

        </div>
      </div>
    </div>
  )
}

function Logo() {
  return (
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:20}}>
      <div>
        <div style={{fontSize:20,fontWeight:700,letterSpacing:-.5}}>아틀리에 하우스 3D 프린팅 견적 시스템</div>
      </div>
    </div>
  )
}
