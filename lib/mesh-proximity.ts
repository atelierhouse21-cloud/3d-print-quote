// 서피스 겹침(자기교차) · 좁은 간격(간섭) 근사 감지 — 참고용 휴리스틱.
// 전수 비교는 O(n^2)라 불가능하므로, 공간 격자로 "가까운 삼각형 쌍"만 검사한다.
// 반환: overlap/gap 에 연루된 삼각형 인덱스 배열(중복 제거).
//
// - overlap(겹침): 인접(정점 공유)하지 않은 두 삼각형이 SAT로 교차하면 겹침으로 본다.
// - gap(좁은 간격): 서로 마주 보는(법선이 반대이고 서로의 앞쪽에 있는) 두 면 사이 거리가
//   gapMinMm 미만이면 "출력이 붙어버릴 수 있는 좁은 간격"으로 본다.
//   (속이 찬 '얇은 벽'은 별도 검사가 담당 — 여기서는 '비어 있는 간격'만 본다.)

export type ProximityOpts = { gapMinMm: number; overlapEnabled: boolean; gapEnabled: boolean; vertexMergeMm: number }

const PROX_MAX_TRIS = 120000          // 이보다 큰 메시는 성능상 근접 검사 건너뜀
const MAX_PAIR_TESTS = 6_000_000      // 쌍 검사 상한(초과 시 중단)
const MAX_CELLS_PER_TRI = 64          // 한 삼각형이 너무 많은 셀을 차지하면 중심 셀에만 넣음

export function detectProximityIssues(v: Float32Array, opts: ProximityOpts): { overlap: number[]; gap: number[] } {
  const triCount = Math.floor(v.length / 9)
  if (triCount < 2 || triCount > PROX_MAX_TRIS) return { overlap: [], gap: [] }
  if (!opts.overlapEnabled && !opts.gapEnabled) return { overlap: [], gap: [] }
  const gapT = opts.gapMinMm > 0 ? opts.gapMinMm : 0.8

  // 삼각형별 정점·AABB·법선·중심 미리 계산
  const minx = new Float32Array(triCount), miny = new Float32Array(triCount), minz = new Float32Array(triCount)
  const maxx = new Float32Array(triCount), maxy = new Float32Array(triCount), maxz = new Float32Array(triCount)
  const nx = new Float32Array(triCount), ny = new Float32Array(triCount), nz = new Float32Array(triCount)
  const cxs = new Float32Array(triCount), cys = new Float32Array(triCount), czs = new Float32Array(triCount)
  let extentSum = 0
  for (let t = 0; t < triCount; t++) {
    const i = t * 9
    const ax=v[i],ay=v[i+1],az=v[i+2], bx=v[i+3],by=v[i+4],bz=v[i+5], cx=v[i+6],cy=v[i+7],cz=v[i+8]
    const lx=Math.min(ax,bx,cx), ly=Math.min(ay,by,cy), lz=Math.min(az,bz,cz)
    const hx=Math.max(ax,bx,cx), hy=Math.max(ay,by,cy), hz=Math.max(az,bz,cz)
    minx[t]=lx;miny[t]=ly;minz[t]=lz; maxx[t]=hx;maxy[t]=hy;maxz[t]=hz
    let ux=bx-ax,uy=by-ay,uz=bz-az, wx=cx-ax,wy=cy-ay,wz=cz-az
    let Nx=uy*wz-uz*wy, Ny=uz*wx-ux*wz, Nz=ux*wy-uy*wx
    const nl=Math.hypot(Nx,Ny,Nz)||1; nx[t]=Nx/nl;ny[t]=Ny/nl;nz[t]=Nz/nl
    cxs[t]=(ax+bx+cx)/3; cys[t]=(ay+by+cy)/3; czs[t]=(az+bz+cz)/3
    extentSum += Math.max(hx-lx,hy-ly,hz-lz)
  }
  const avgExtent = extentSum / triCount
  const cell = Math.max(gapT, avgExtent, 1e-3)
  const inv = 1 / cell

  // 용접 정점 id(인접 판정용)
  const q = 1 / Math.max(opts.vertexMergeMm, 1e-4)
  const idMap = new Map<string, number>(); let nextId = 0
  const gid = (i: number) => { const k = `${Math.round(v[i]*q)},${Math.round(v[i+1]*q)},${Math.round(v[i+2]*q)}`; let x = idMap.get(k); if (x === undefined) { x = nextId++; idMap.set(k, x) } return x }
  const vA = new Int32Array(triCount), vB = new Int32Array(triCount), vC = new Int32Array(triCount)
  for (let t = 0; t < triCount; t++) { const i=t*9; vA[t]=gid(i); vB[t]=gid(i+3); vC[t]=gid(i+6) }
  const adjacent = (a: number, b: number) => {
    const a0=vA[a],a1=vB[a],a2=vC[a], b0=vA[b],b1=vB[b],b2=vC[b]
    return a0===b0||a0===b1||a0===b2||a1===b0||a1===b1||a1===b2||a2===b0||a2===b1||a2===b2
  }

  // 공간 격자 삽입(간격 검사를 위해 AABB를 gapT만큼 확장)
  const grid = new Map<string, number[]>()
  const pad = gapT
  for (let t = 0; t < triCount; t++) {
    const x0=Math.floor((minx[t]-pad)*inv), x1=Math.floor((maxx[t]+pad)*inv)
    const y0=Math.floor((miny[t]-pad)*inv), y1=Math.floor((maxy[t]+pad)*inv)
    const z0=Math.floor((minz[t]-pad)*inv), z1=Math.floor((maxz[t]+pad)*inv)
    const span=(x1-x0+1)*(y1-y0+1)*(z1-z0+1)
    if (span > MAX_CELLS_PER_TRI) {
      const k=`${Math.floor(cxs[t]*inv)},${Math.floor(cys[t]*inv)},${Math.floor(czs[t]*inv)}`
      const g=grid.get(k); if(g)g.push(t); else grid.set(k,[t]); continue
    }
    for (let x=x0;x<=x1;x++) for (let y=y0;y<=y1;y++) for (let z=z0;z<=z1;z++) {
      const k=`${x},${y},${z}`; const g=grid.get(k); if(g)g.push(t); else grid.set(k,[t])
    }
  }

  const overlap = new Set<number>(), gap = new Set<number>()
  const seen = new Set<number>()
  let tests = 0
  outer:
  for (const arr of Array.from(grid.values())) {
    const m = arr.length
    if (m < 2) continue
    for (let p=0;p<m;p++) for (let r=p+1;r<m;r++) {
      let a=arr[p], b=arr[r]; if (a>b){const tmp=a;a=b;b=tmp}
      const pairKey = a*triCount + b
      if (seen.has(pairKey)) continue
      seen.add(pairKey)
      if (++tests > MAX_PAIR_TESTS) break outer
      if (adjacent(a,b)) continue
      // AABB 빠른 배제(간격 포함)
      if (maxx[a]+pad<minx[b]||maxx[b]+pad<minx[a]||maxy[a]+pad<miny[b]||maxy[b]+pad<miny[a]||maxz[a]+pad<minz[b]||maxz[b]+pad<minz[a]) continue

      if (opts.overlapEnabled && triTriIntersect(v,a,b)) { overlap.add(a); overlap.add(b); continue }

      if (opts.gapEnabled) {
        // 마주 보는 면인가: 법선이 반대이고, 서로가 상대의 앞쪽(법선 방향)에 있어야 '빈 간격'
        const ndot = nx[a]*nx[b]+ny[a]*ny[b]+nz[a]*nz[b]
        if (ndot >= -0.2) continue
        const abx=cxs[b]-cxs[a], aby=cys[b]-cys[a], abz=czs[b]-czs[a]
        if (nx[a]*abx+ny[a]*aby+nz[a]*abz <= 0) continue       // b가 a의 앞쪽이 아님(→ 속찬 벽)
        if (nx[b]*abx+ny[b]*aby+nz[b]*abz >= 0) continue       // a가 b의 앞쪽이 아님
        const d = triTriApproxDist(v,a,b,gapT)
        if (d > 1e-3 && d < gapT) { gap.add(a); gap.add(b) }
      }
    }
  }
  return { overlap: Array.from(overlap), gap: Array.from(gap) }
}

// ── 기하 보조 ──────────────────────────────────────────
// SAT 기반 삼각형-삼각형 교차(겹침) 판정
function triTriIntersect(v: Float32Array, ta: number, tb: number): boolean {
  const ia=ta*9, ib=tb*9
  const A=[[v[ia],v[ia+1],v[ia+2]],[v[ia+3],v[ia+4],v[ia+5]],[v[ia+6],v[ia+7],v[ia+8]]]
  const B=[[v[ib],v[ib+1],v[ib+2]],[v[ib+3],v[ib+4],v[ib+5]],[v[ib+6],v[ib+7],v[ib+8]]]
  const sub=(p:number[],q:number[])=>[p[0]-q[0],p[1]-q[1],p[2]-q[2]]
  const cross=(p:number[],q:number[])=>[p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]]
  const ea=[sub(A[1],A[0]),sub(A[2],A[1]),sub(A[0],A[2])]
  const eb=[sub(B[1],B[0]),sub(B[2],B[1]),sub(B[0],B[2])]
  const axes:number[][]=[cross(ea[0],ea[1]),cross(eb[0],eb[1])]
  for(const x of ea)for(const y of eb)axes.push(cross(x,y))
  const eps=1e-6
  for(const ax of axes){
    const l2=ax[0]*ax[0]+ax[1]*ax[1]+ax[2]*ax[2]
    if(l2<1e-12)continue
    let minA=Infinity,maxA=-Infinity,minB=Infinity,maxB=-Infinity
    for(const p of A){const d=p[0]*ax[0]+p[1]*ax[1]+p[2]*ax[2];if(d<minA)minA=d;if(d>maxA)maxA=d}
    for(const p of B){const d=p[0]*ax[0]+p[1]*ax[1]+p[2]*ax[2];if(d<minB)minB=d;if(d>maxB)maxB=d}
    if(maxA<minB-eps||maxB<minA-eps)return false
  }
  return true
}

// 두 삼각형 사이 근사 최소거리(각 정점→상대 삼각형 최근접점 거리의 최솟값)
function triTriApproxDist(v: Float32Array, ta: number, tb: number, cap: number): number {
  const ia=ta*9, ib=tb*9
  const A=[[v[ia],v[ia+1],v[ia+2]],[v[ia+3],v[ia+4],v[ia+5]],[v[ia+6],v[ia+7],v[ia+8]]]
  const B=[[v[ib],v[ib+1],v[ib+2]],[v[ib+3],v[ib+4],v[ib+5]],[v[ib+6],v[ib+7],v[ib+8]]]
  let best=Infinity
  for(const p of A){const d=ptTriDist(p,B[0],B[1],B[2]);if(d<best)best=d;if(best<=cap*0.2)return best}
  for(const p of B){const d=ptTriDist(p,A[0],A[1],A[2]);if(d<best)best=d;if(best<=cap*0.2)return best}
  return best
}

// 점 p 와 삼각형(a,b,c) 사이 최소거리 (Ericson, Real-Time Collision Detection)
function ptTriDist(p:number[],a:number[],b:number[],c:number[]):number {
  const sub=(u:number[],w:number[])=>[u[0]-w[0],u[1]-w[1],u[2]-w[2]]
  const dot=(u:number[],w:number[])=>u[0]*w[0]+u[1]*w[1]+u[2]*w[2]
  const ab=sub(b,a), ac=sub(c,a), ap=sub(p,a)
  const d1=dot(ab,ap), d2=dot(ac,ap)
  if(d1<=0&&d2<=0)return Math.hypot(ap[0],ap[1],ap[2])
  const bp=sub(p,b), d3=dot(ab,bp), d4=dot(ac,bp)
  if(d3>=0&&d4<=d3)return Math.hypot(bp[0],bp[1],bp[2])
  const vc=d1*d4-d3*d2
  if(vc<=0&&d1>=0&&d3<=0){const w=d1/(d1-d3);const q=[a[0]+ab[0]*w,a[1]+ab[1]*w,a[2]+ab[2]*w];const e=sub(p,q);return Math.hypot(e[0],e[1],e[2])}
  const cp=sub(p,c), d5=dot(ab,cp), d6=dot(ac,cp)
  if(d6>=0&&d5<=d6)return Math.hypot(cp[0],cp[1],cp[2])
  const vb=d5*d2-d1*d6
  if(vb<=0&&d2>=0&&d6<=0){const w=d2/(d2-d6);const q=[a[0]+ac[0]*w,a[1]+ac[1]*w,a[2]+ac[2]*w];const e=sub(p,q);return Math.hypot(e[0],e[1],e[2])}
  const va=d3*d6-d5*d4
  if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0){const w=(d4-d3)/((d4-d3)+(d5-d6));const q=[b[0]+(c[0]-b[0])*w,b[1]+(c[1]-b[1])*w,b[2]+(c[2]-b[2])*w];const e=sub(p,q);return Math.hypot(e[0],e[1],e[2])}
  // 내부(면에 투영): 평면까지 수직거리
  const denom=1/(va+vb+vc)
  const w1=vb*denom, w2=vc*denom
  const q=[a[0]+ab[0]*w1+ac[0]*w2,a[1]+ab[1]*w1+ac[1]*w2,a[2]+ab[2]*w1+ac[2]*w2]
  const e=sub(p,q);return Math.hypot(e[0],e[1],e[2])
}
