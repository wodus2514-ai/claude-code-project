/*
 * 품목(과자류, 라면류 …). 품목을 늘리거나 이름 규칙을 바꿀 때는 이 파일만 고치면 된다.
 * 아래 순서대로 화면에 나온다. 품목을 더하려면 { name, words } 한 줄을 추가한다.
 *
 * 이름에 words가 들어 있으면 그 품목으로 짐작한다. 여러 개가 들어 있으면 이름의 맨 뒤쪽 것을 따른다.
 *   예: "콜라젤리" → 젤리(과자류), "오레오 아이스크림" → 아이스크림류
 * weak은 맛 이름으로도 자주 쓰여서, 다른 낱말이 하나도 없을 때만 쓴다. 예: "킷캣 녹차" → 과자류
 * 낱말 바로 뒤에 "맛"이나 "향"이 붙으면 무시한다. 예: "포테토칩 육개장사발면맛" → 과자류
 */
(function () {
  'use strict';
  const words = s => s.trim().split(/\s+/);

  const CATEGORIES = [
    { name: '과자류', words: [...words(`
      과자 스낵 쿠키 비스킷 비스켓 크래커 칩 팝콘 젤리 사탕 캔디 캬라멜 카라멜 초콜릿 초콜렛 초코바 껌 파이 빵 케이크 케익 도넛 와플 웨하스 강정 땅콩 아몬드
      양갱 뻥튀기 나쵸 라면땅 라면스낵 뿌셔뿌셔 아이스브레이커스`), ...(window.Snacks || [])] },
    { name: '라면류', words: words(`
      라면 컵면 사발면 큰사발 탕면 볶음면 비빔면 짜장면 자장면 쫄면 냉면 스낵면 사리면 건면 우동 국수 짬뽕 스파게티 컵누들
      짜파게티 짜파구리 너구리 불닭 무파마 왕뚜껑 배홍동 새우탕 공화춘 짜슐랭 도시락`) },
    { name: '음료류', words: words(`
      음료 드링크 주스 쥬스 에이드 스무디 콜라 사이다 탄산수 생수 워터 두유 식혜 수정과 커피믹스 아메리카노 카페라떼 아이스티 콤부차 보리차 수염차 헛개차 헛개수 둥글레차
      초코우유 초콜릿우유 딸기우유 바나나우유 바나나맛우유 커피우유 흰우유 서울우유 초코라떼
      코카콜라 펩시 칠성 스프라이트 환타 밀키스 웰치스 웰치소다 데미소다 맥콜 암바사 닥터페퍼 트레비 씨그램 포카리 게토레이 파워에이드 토레타 이프로 2%부족할때
      핫식스 몬스터에너지 레드불 박카스 비타500 비타오백 갈아만든배 쌕쌕 봉봉 코코팜 델몬트 미닛메이드 트로피카나 초록매실 아침햇살 하늘보리 17차 쿨피스 피크닉 카프리썬
      삼다수 아이시스 백산수 평창수 에비앙 레쓰비 티오피 조지아 칸타타 맥심 스타벅스 바리스타룰스 데자와 실론티 립톤 베지밀 야쿠르트 불가리스 초코에몽 미떼 핫초코`),
      weak: words('우유 커피 라떼 녹차 홍차 밀크티 요구르트 코코아') },
    { name: '아이스크림류', words: words(`
      아이스크림 아이스바 아이스콘 소프트콘 빙수 샤베트 젤라또
      메로나 월드콘 부라보콘 구구콘 슈퍼콘 스크류바 죠스바 돼지바 수박바 누가바 쌍쌍바 바밤바 보석바 메가톤바 캔디바 비비빅 더위사냥 빵빠레 빵또아 투게더 설레임
      탱크보이 폴라포 빠삐코 뽕따 옥동자 아맛나 와일드바디 싸만코 찰떡아이스 나뚜루 하겐다즈 끌레도르 엔초 티코 조안나 호두마루 체리마루 요맘때 거북알 아시나요`),
      weak: ['아이스'] },
    { name: '기타', words: words(`
      물티슈 티슈 휴지 마스크 건전지 라이터 봉투 칫솔 치약 스티커 장난감 우산 종이컵 얼음컵 아이스컵 나무젓가락
      햇반 즉석밥 컵밥 볶음밥 소스 참치 통조림 도시락김 소시지 소세지 핫바 맥스봉 천하장사 핫도그 만두 계란 달걀`) },
  ];
  const DEFAULT = '과자류'; // 아무 낱말도 없을 때

  const names = CATEGORIES.map(c => c.name);
  const flat = s => String(s || '').toLowerCase().replace(/[\s\-·.,()[\]]/g, '');
  const RULES = CATEGORIES.flatMap(c => [[c.words, 1], [c.weak || [], 0]]
    .flatMap(([list, strong]) => list.map(w => ({ name: c.name, word: flat(w), strong }))));

  function guess(productName) {
    const text = flat(productName);
    let best = null;
    for (const { name, word, strong } of RULES) {
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
        const end = at + word.length;
        if (/[맛향]/.test(text[end] || '')) continue;
        const score = [strong, end, word.length];
        const i = best ? score.findIndex((v, k) => v !== best.score[k]) : 0;
        if (i >= 0 && (!best || score[i] > best.score[i])) best = { name, score };
      }
    }
    return best ? best.name : DEFAULT;
  }

  window.Category = {
    names,
    guess,
    /** 저장된 품목이 있으면 그대로, 없으면(예전 데이터) 이름으로 짐작 */
    of: p => (names.includes(p.category) ? p.category : guess(p.name)),
  };
})();
