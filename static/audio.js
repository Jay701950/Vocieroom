// 보이스룸 오디오 확장
//  1) 출력 볼륨을 최대 300%까지 (100%를 넘는 부분은 WebAudio 로 키우고, 소리가 찢어지지 않게 리미터를 걸어요)
//  2) 입장·퇴장·채팅 알림음을 더 크고 또렷하게 (알림음 크기 설정 추가, 내가 들어가고 나갈 때도 소리가 나요)
//  3) 방 안 하단에 볼륨 버튼 (눌러서 바로 조절)
// index.html 은 그대로 두고, 서버(src/main.rs 의 index_page)가 이 파일을 붙여서 내려줘요.
(() => {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, Number.isFinite(+v) ? +v : a));

  // ---------- 설정 기본값 ----------
  // 원래 코드는 audio.volume 이 0~100 일 때만 동작해요 (그 위로 가면 오류가 나요).
  // 그래서 100 을 넘는 값은 vb 에 따로 두고, 원래 코드가 쓰는 vol 은 100 에서 멈춰 둬요.
  if (ST.vb == null) ST.vb = clamp(ST.vol == null ? 100 : ST.vol, 0, 300);
  if (ST.sv == null) ST.sv = 200;
  if (ST.tts == null) ST.tts = 0;
  ST.vol = Math.min(100, clamp(ST.vb, 0, 300));

  // ---------- 볼륨 증폭 ----------
  const chain = new WeakMap(); // <audio> → { ctx, src, g }
  let master = null;
  let masterCtx = null;

  function getMaster() {
    if (!ctx || ctx.state === 'closed') return null;
    if (masterCtx !== ctx) {
      masterCtx = ctx;
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -9;
      lim.knee.value = 16;
      lim.ratio.value = 16;
      lim.attack.value = 0.003;
      lim.release.value = 0.2;
      lim.connect(ctx.destination);
      master = lim;
    }
    return master;
  }

  // 한 사람의 목소리(<audio>)를 지금 볼륨 설정에 맞게 내보내요.
  //  - 100% 이하: 원래대로 <audio> 로 재생
  //  - 100% 초과: <audio> 는 소리를 끄고, 같은 목소리를 WebAudio 증폭 경로로 재생
  function route(a) {
    const boost = clamp(ST.vb, 0, 300) / 100;
    let c = chain.get(a);
    if (boost <= 1) {
      if (c) c.g.gain.value = 0;
      if (a.muted) a.muted = false;
      return;
    }
    const m = getMaster();
    if (!m || !a.srcObject) return;
    if (!c || c.ctx !== ctx) {
      try {
        const src = ctx.createMediaStreamSource(a.srcObject);
        const g = ctx.createGain();
        src.connect(g);
        g.connect(m);
        c = { ctx, src, g };
        chain.set(a, c);
      } catch (e) {
        console.warn('[audio] 볼륨 증폭을 켤 수 없어요', e);
        return;
      }
    }
    c.g.gain.value = boost;
    a.muted = true;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  function syncBoost() {
    document.querySelectorAll('#audios audio').forEach(route);
    if (typeof paintPop === 'function') paintPop();
  }

  let paintTts = () => {};
  let wasTts = ST.tts;
  const applySt0 = window.applySt;
  window.applySt = function () {
    ST.vol = Math.min(100, clamp(ST.vb, 0, 300));
    const r = applySt0.apply(this, arguments);
    syncBoost();
    paintTts();
    // 읽어주기를 켜는 순간 한 번 말해 줘요 (모바일은 터치한 직후에 한 번 말해야 소리가 나요)
    if (ST.tts && !wasTts) speak('메시지를 읽어드릴게요');
    wasTts = ST.tts;
    return r;
  };

  const audios = document.getElementById('audios');
  if (audios) {
    new MutationObserver((ms) => {
      ms.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.tagName === 'AUDIO') route(n);
      }));
    }).observe(audios, { childList: true });
  }

  // ---------- 알림음 ----------
  const bus = new WeakMap(); // AudioContext → GainNode
  function sfxBus(c) {
    let g = bus.get(c);
    if (!g) {
      g = c.createGain();
      const lim = c.createDynamicsCompressor();
      lim.threshold.value = -12;
      lim.knee.value = 12;
      lim.ratio.value = 12;
      lim.attack.value = 0.002;
      lim.release.value = 0.18;
      g.connect(lim);
      lim.connect(c.destination);
      bus.set(c, g);
    }
    g.gain.value = clamp(ST.sv, 0, 300) / 100;
    return g;
  }

  function note(c, out, t0, f, dur, vol) {
    const o1 = c.createOscillator();
    const o2 = c.createOscillator();
    const g = c.createGain();
    const g2 = c.createGain();
    o1.type = 'triangle';
    o2.type = 'sine';
    o1.frequency.setValueAtTime(f, t0);
    o2.frequency.setValueAtTime(f * 2, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    g2.gain.value = 0.28;
    o1.connect(g);
    o2.connect(g2);
    g2.connect(g);
    g.connect(out);
    o1.start(t0);
    o2.start(t0);
    o1.stop(t0 + dur + 0.03);
    o2.stop(t0 + dur + 0.03);
  }

  // [음 높이(Hz), 시작 시간(초), 길이(초)] — 폰 스피커에서 잘 들리도록 높은 음 위주
  const SND = {
    join: [[784, 0, 0.26], [1047, 0.09, 0.26], [1319, 0.18, 0.42]], // 올라가는 소리
    mine: [[659, 0, 0.22], [988, 0.09, 0.26], [1319, 0.18, 0.46]], // 내가 들어갔을 때
    leave: [[1319, 0, 0.22], [988, 0.1, 0.26], [740, 0.2, 0.46]], // 내려가는 소리
    bye: [[988, 0, 0.2], [659, 0.1, 0.42]], // 내가 나갈 때
    chat: [[1245, 0, 0.08], [1661, 0.06, 0.12]],
  };

  function play(k, c, scale) {
    c = c || ctx;
    if (!c || c.state === 'closed') return;
    if (c.state === 'suspended') c.resume().catch(() => {});
    const out = sfxBus(c);
    const t0 = c.currentTime + 0.03;
    const v = (k === 'chat' ? 0.3 : 0.4) * (scale || 1);
    (SND[k] || SND.chat).forEach(([f, dt, d]) => note(c, out, t0 + dt, f, d, v));
  }
  window.__vrPlay = play;

  // 채팅 알림음: 내가 말하는 중에는 소리를 내지 않아요.
  // (스피커로 나온 소리가 마이크로 들어가면 에코 제거 기능이 내 목소리를 잠깐 끊어 버려요)
  // 다른 사람이 말하는 중이면 작게 내요.
  function chatSound() {
    if (document.querySelector('.tile.me.speak')) return;
    play('chat', undefined, document.querySelector('.tile.speak') ? 0.5 : 0.8);
  }

  window.sfx = function (k) {
    if (k === 'chat' ? ST.csfx : ST.sfx) {
      try {
        if (k === 'chat') chatSound();
        else play(k === 'join' || k === 'leave' ? k : 'chat');
      } catch (e) {
        console.warn('[audio] 알림음 실패', e);
      }
    }
    if (ST.hap) navigator.vibrate?.(k === 'chat' ? 8 : 14);
  };

  // 내가 방에 들어갔을 때 (welcome 을 받는 순간)
  const onMsg0 = window.onMsg;
  if (typeof onMsg0 === 'function') {
    window.onMsg = function (m) {
      try {
        if (m && m.t === 'welcome' && ST.sfx) play('mine');
      } catch (e) {}
      return onMsg0.apply(this, arguments);
    };
  }

  // 내가 나갈 때: 방의 오디오가 바로 닫히니까 임시 오디오로 소리만 내요
  const leave0 = window.leave;
  if (typeof leave0 === 'function') {
    window.leave = function () {
      if (local && ST.sfx) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          const c = new AC();
          play('bye', c);
          setTimeout(() => c.close().catch(() => {}), 1600);
        } catch (e) {}
      }
      hidePop();
      try {
        if (synth) synth.cancel();
        queued = 0;
      } catch (e) {}
      return leave0.apply(this, arguments);
    };
  }

  // ---------- 메시지 읽어주기 (TTS) ----------
  const synth = window.speechSynthesis || null;
  let voice = null;
  let queued = 0;
  const pickVoice = () => {
    if (!synth) return;
    const vs = synth.getVoices();
    voice = vs.find((v) => /^ko[-_]KR$/i.test(v.lang)) || vs.find((v) => /^ko/i.test(v.lang)) || null;
  };
  if (synth) {
    pickVoice();
    if (synth.addEventListener) synth.addEventListener('voiceschanged', pickVoice);
  }
  function speak(text) {
    if (!synth || !text) return;
    try {
      if (queued > 3) {
        synth.cancel(); // 밀리면 오래된 건 버려요
        queued = 0;
      }
      const u = new SpeechSynthesisUtterance(String(text).slice(0, 220));
      u.lang = 'ko-KR';
      if (voice) u.voice = voice;
      u.rate = 1.05;
      u.volume = 1;
      const done = () => {
        queued = Math.max(0, queued - 1);
      };
      u.onend = done;
      u.onerror = done;
      queued++;
      synth.speak(u);
    } catch (e) {
      queued = 0;
    }
  }
  // 새 메시지가 오면 읽어 줘요 (내가 보낸 것·지난 대화 기록은 제외)
  const addMsg0 = window.addMsg;
  if (typeof addMsg0 === 'function') {
    window.addMsg = function (m, hist) {
      const r = addMsg0.apply(this, arguments);
      try {
        if (ST.tts && !hist && m && m.id !== myId) speak((m.name || '') + ', ' + m.text);
      } catch (e) {}
      return r;
    };
  }
  // 채팅창 입력칸 위의 "메시지 읽어주기" 버튼
  const chatInput = document.querySelector('#mChat .cin');
  if (chatInput) {
    const rowEl = document.createElement('div');
    rowEl.className = 'ttsrow';
    const tb = document.createElement('button');
    tb.id = 'ttsb';
    tb.type = 'button';
    tb.innerHTML = IC.vol + '<span>메시지 읽어주기</span><i class="st">끔</i>';
    rowEl.append(tb);
    chatInput.before(rowEl);
    paintTts = () => {
      tb.classList.toggle('on', !!ST.tts);
      tb.setAttribute('aria-pressed', ST.tts ? 'true' : 'false');
      tb.querySelector('.st').textContent = synth ? (ST.tts ? '켬' : '끔') : '지원 안 함';
    };
    if (!synth) tb.disabled = true;
    tb.addEventListener('click', () => {
      if (!synth) return toast('이 기기에서는 읽어주기를 쓸 수 없어요');
      setSt('tts', ST.tts ? 0 : 1);
      if (!ST.tts) {
        synth.cancel();
        queued = 0;
      }
    });
  }
  // 메시지를 누르면 그 메시지를 읽어 줘요
  const msgBox = document.getElementById('msgs');
  if (msgBox && synth) {
    msgBox.addEventListener('click', (e) => {
      const d = e.target.closest('.msg');
      if (!d || d.classList.contains('sys')) return;
      const who = d.querySelector('.who');
      const tx = d.querySelector('span:not(.who)');
      synth.cancel();
      queued = 0;
      speak((who ? who.textContent + ', ' : '') + (tx ? tx.textContent : ''));
    });
  }

  // ---------- 설정 화면: 볼륨 · 알림음 크기 ----------
  const audioTab = SETS.find((c) => c[0] === '오디오');
  if (audioTab) {
    const rows = audioTab[1];
    const i = rows.findIndex((r) => r[1] === 'vol');
    const volRow = ['rng', 'vb', '출력 볼륨|100%가 기본이에요. 최대 300%까지 키울 수 있어요', 0, 300];
    if (i >= 0) rows[i] = volRow;
    else rows.push(volRow);
    const j = rows.findIndex((r) => r[1] === 'sfx');
    rows.splice(j >= 0 ? j + 1 : rows.length, 0, ['rng', 'sv', '알림음 크기|입장·퇴장·채팅 소리 (100%가 기본, 최대 300%)', 0, 300]);
  }
  const chatTab = SETS.find((c) => c[0] === '채팅·알림');
  if (chatTab) {
    chatTab[1].splice(2, 0, ['tog', 'tts', '메시지 읽어주기(TTS)|새 메시지를 소리 내어 읽어 줘요 (이어폰을 쓰면 더 좋아요)']);
  }
  // 슬라이더 옆에 지금 값(%) 보여 주기
  const row0 = window.row;
  if (typeof row0 === 'function') {
    window.row = function (def) {
      const d = row0.apply(this, arguments);
      try {
        if (def && def[0] === 'rng') {
          const r = d.querySelector('input[type=range]');
          const l = d.firstElementChild;
          if (r && l && l.firstChild) {
            const b = document.createElement('span');
            b.className = 'rv';
            const pct = ['vb', 'sv', 'vol', 'svol'].includes(def[1]);
            const f = () => {
              b.textContent = r.value + (pct ? '%' : '');
            };
            f();
            r.addEventListener('input', f);
            l.firstChild.after(b);
          }
        }
      } catch (e) {}
      return d;
    };
  }

  // ---------- 방 안 볼륨 버튼 + 팝업 ----------
  const dock = document.querySelector('.dock');
  const chatb = document.getElementById('chatb');
  let pop = null;
  let popBtn = null;
  let paintPop = null;
  function hidePop() {
    if (pop) pop.hidden = true;
    if (popBtn) popBtn.classList.remove('on');
  }
  if (dock && chatb) {
    popBtn = document.createElement('button');
    popBtn.className = 'round';
    popBtn.id = 'volb';
    popBtn.setAttribute('aria-label', '볼륨');
    popBtn.innerHTML = IC.vol;
    dock.insertBefore(popBtn, chatb);

    pop = document.createElement('div');
    pop.className = 'volpop';
    pop.hidden = true;
    pop.innerHTML = '<div class="vp-top"><span>볼륨</span><b id="vpv">100%</b></div><input type="range" id="vpr" min="0" max="300" step="5" value="100"><div class="vp-ticks"><i>0%</i><i>100%</i><i>200%</i><i>300%</i></div>';
    document.body.append(pop);
    const vr = pop.querySelector('#vpr');
    const vv = pop.querySelector('#vpv');

    paintPop = () => {
      const v = clamp(ST.vb, 0, 300);
      vr.value = v;
      vv.textContent = Math.round(v) + '%';
      vr.style.setProperty('--p', v / 3 + '%');
      popBtn.innerHTML = v === 0 ? IC.volOff : IC.vol;
    };
    vr.addEventListener('input', () => setSt('vb', +vr.value));
    popBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const show = pop.hidden;
      pop.hidden = !show;
      popBtn.classList.toggle('on', show);
      if (show) paintPop();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!pop.hidden && !pop.contains(e.target) && !popBtn.contains(e.target)) hidePop();
    });
    paintPop();
  }

  window.__vrAudio = { chain, route, getMaster };
  window.applySt();
})();
