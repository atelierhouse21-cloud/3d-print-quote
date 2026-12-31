// 견고한 STL 파서 — ASCII/바이너리 자동 판별 + 비정상 삼각형 수 방어
//
// three.js STLLoader는 "solid 로 시작하지 않으면 무조건 바이너리로 간주"하는 방식이라,
// solid 로 시작하지 않는 ASCII STL이나 손상된 파일에서 80바이트 뒤 4바이트를
// 삼각형 수로 잘못 읽어 수십억 개로 해석 → 거대한 배열 할당 시도 →
// "Invalid typed array length" 로 죽는 문제가 있다. 이를 방지한다.
//
// 반환: "삼각형 스프(triangle soup)" Float32Array.
//   삼각형 1개 = 9 float (꼭짓점 3개 × xyz). STLLoader의 position 속성과 동일한 형태.

export function parseStlToTriangleSoup(buffer: ArrayBuffer): Float32Array {
  const byteLength = buffer.byteLength
  if (byteLength < 84) {
    // 바이너리 최소 크기(헤더 80 + 개수 4)에도 못 미침 → ASCII 로만 시도
    return parseAscii(new TextDecoder().decode(buffer))
  }

  const view = new DataView(buffer)
  const nDecl = view.getUint32(80, true)

  // 1) 바이너리 확정: 선언된 삼각형 수가 파일 크기와 정확히 일치(가장 흔한 슬라이서 바이너리 STL)
  if (byteLength === 84 + nDecl * 50) {
    return parseBinary(view, byteLength, nDecl)
  }

  // 2) ASCII 판별: 앞부분에서 facet/vertex 토큰 확인(대소문자·선행 공백 허용)
  //    바이너리 헤더에 'solid' 글자가 들어간 경우가 있어 'solid' 단독으로는 판별하지 않는다.
  const head = new TextDecoder()
    .decode(new Uint8Array(buffer, 0, Math.min(byteLength, 2048)))
    .toLowerCase()
  if (head.includes('facet') || head.includes('vertex')) {
    return parseAscii(new TextDecoder().decode(buffer))
  }

  // 3) 크기 공식엔 안 맞지만 ASCII 토큰도 없음(후행 바이트가 붙은 바이너리 등)
  //    → 바이너리로 시도하되, 삼각형 수를 실제 파일 용량으로 제한해 과대 할당을 원천 차단
  const nMax = Math.floor((byteLength - 84) / 50)
  const n = Math.min(nDecl, nMax)
  if (n > 0) return parseBinary(view, byteLength, n)

  throw new Error('지원하지 않거나 손상된 STL 파일입니다')
}

function parseBinary(view: DataView, byteLength: number, nWanted: number): Float32Array {
  // 안전장치: 삼각형 수는 항상 실제 파일 용량 이내로 제한
  const nMax = Math.floor((byteLength - 84) / 50)
  const n = Math.max(0, Math.min(nWanted, nMax))
  const v = new Float32Array(n * 9)
  let o = 84
  for (let i = 0; i < n; i++) {
    o += 12 // 법선(normal) 3 float 건너뜀
    for (let j = 0; j < 9; j++) { v[i * 9 + j] = view.getFloat32(o, true); o += 4 }
    o += 2  // attribute byte count
  }
  return v
}

function parseAscii(text: string): Float32Array {
  const v: number[] = []
  const re = /vertex\s+([\d.eE+\-]+)\s+([\d.eE+\-]+)\s+([\d.eE+\-]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) v.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]))
  return new Float32Array(v)
}
