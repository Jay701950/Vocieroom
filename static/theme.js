// 보이스룸 새 디자인 스크립트 (스타일은 theme.css)
//  - 설정 → 화면 → 디자인: 새 디자인 / 이전 디자인
//  - 로고를 움직이는 이퀄라이저로, 로비 방 카드에 인원 숫자(2/4)를 보여줘요
// index.html 은 그대로 두고, 서버(src/main.rs 의 index_page)가 이 파일을 붙여서 내려줘요.
(() => {
  const root = document.documentElement;
  if (ST.ui == null) ST.ui = 'new';
  const apply = () => {
    if (ST.ui === 'classic') root.setAttribute('data-ui', 'classic');
    else root.removeAttribute('data-ui');
  };
  const applySt0 = window.applySt;
  window.applySt = function () {
    const r = applySt0.apply(this, arguments);
    apply();
    return r;
  };
  apply();

  // 설정 → 화면 → 디자인
  const tab = SETS.find((c) => c[0] === '화면');
  if (tab) {
    tab[1].unshift(['sel', 'ui', '디자인|새 디자인이 마음에 안 들면 이전 디자인으로 돌릴 수 있어요', [['new', '새 디자인'], ['classic', '이전 디자인']]]);
  }

  // 화면 공유 버튼: 위쪽 화살표 아이콘
  const UP = SV('<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M5 14v4a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-4"/>');
  IC.share = UP;
  const shb = document.getElementById('shb');
  if (shb) shb.innerHTML = UP;

  // 로고: 움직이는 이퀄라이저
  const logo = document.querySelector('.logo svg');
  if (logo) {
    logo.insertAdjacentHTML(
      'afterend',
      '<svg class="eq" width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">' +
        '<defs><linearGradient id="lg2" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#d6ccff"/><stop offset="1" stop-color="#6fdcff"/></linearGradient></defs>' +
        '<rect width="34" height="34" rx="11" fill="url(#lg2)" opacity=".16"/>' +
        '<rect x=".5" y=".5" width="33" height="33" rx="10.5" fill="none" stroke="url(#lg2)" stroke-opacity=".38"/>' +
        '<g fill="url(#lg2)"><rect class="b1" x="8" y="11" width="3.2" height="12" rx="1.6"/><rect class="b2" x="13.4" y="7" width="3.2" height="20" rx="1.6"/>' +
        '<rect class="b3" x="18.8" y="10" width="3.2" height="14" rx="1.6"/><rect class="b4" x="24.2" y="13" width="3.2" height="8" rx="1.6"/></g></svg>'
    );
  }

  // 로그인했을 때는 "안녕하세요, ○○님" 이라서 글자 간격을 좁게
  const drawAcct0 = window.drawAcct;
  if (typeof drawAcct0 === 'function') {
    window.drawAcct = function () {
      const r = drawAcct0.apply(this, arguments);
      const hi = document.getElementById('hi');
      if (hi) hi.classList.toggle('greet', !!me);
      return r;
    };
    window.drawAcct();
  }

  // 방 카드에 인원 숫자
  const card0 = window.roomCard;
  if (typeof card0 === 'function') {
    window.roomCard = function (r) {
      const d = card0.apply(this, arguments);
      try {
        const p = d.querySelector('.pips');
        if (p) {
          const c = document.createElement('span');
          c.className = 'cap';
          c.textContent = r.n + '/' + r.max;
          p.append(c);
        }
      } catch (e) {}
      return d;
    };
    try {
      lastRooms = '';
      loadRooms().catch(() => {});
    } catch (e) {}
  }
})();
