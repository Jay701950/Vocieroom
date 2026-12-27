// 보이스룸 화면 공유 개선
//  - 시작할 때부터 높은 화질로 보내요 (처음에 화질이 낮게 시작해서 한참 올라가는 문제)
//  - 보는 사람이 여러 명이면 한 명에게 보내는 양을 알아서 나눠요 (보내는 쪽 업로드가 모자라서 끊기는 문제)
//  - 컴퓨터(CPU)나 네트워크가 힘들어하면 프레임·해상도를 자동으로 조절하고, 여유가 생기면 다시 올려요
//  - 연결이 끊기면 자동으로 다시 연결하고, 받는 쪽은 버퍼를 조금 늘려서 덜 끊겨 보이게 해요
//  - 통화·화면 공유 연결을 도와주는 서버(STUN/TURN) 목록을 서버(/api/ice)에서 받아와요 (여러 개 가능)
// index.html 은 그대로 두고, 서버(src/main.rs 의 index_page)가 이 파일을 붙여서 내려줘요.
(() => {
  if (ST.sad == null) ST.sad = 1;

  // ---------- 연결 도우미 서버(STUN/TURN) ----------
  fetch('/api/ice')
    .then((r) => r.json())
    .then((list) => {
      if (!Array.isArray(list)) return;
      const have = new Set(ICE.iceServers.flatMap((s) => [].concat(s.urls || [])));
      list.forEach((s) => {
        const urls = [].concat(s.urls || []).filter((u) => !have.has(u));
        if (!urls.length) return;
        urls.forEach((u) => have.add(u));
        ICE.iceServers.push({ ...s, urls });
      });
    })
    .catch(() => {});

  // ---------- 설정 ----------
  const tab = SETS.find((c) => c[0] === '화면 공유');
  if (tab) {
    const rows = tab[1];
    const i = rows.findIndex((r) => r[1] === 'sbr');
    if (i >= 0) {
      rows[i][3] = [[3000, '3 Mbps'], [6000, '6 Mbps (기본)'], [10000, '10 Mbps'], [15000, '15 Mbps'], [20000, '20 Mbps']];
      rows.splice(i + 1, 0, ['tog', 'sad', '자동 화질 조절|보는 사람 수·네트워크·CPU 상태에 맞춰 끊김을 줄여요 (권장)']);
    }
  }

  // ---------- 상태 ----------
  const ctl = { fps: 0, scale: 1, mul: 1 }; // 자동 조절 값 (fps 0 = 설정값 그대로)
  const viewers = () => Object.keys(pcs).filter((k) => k.startsWith('to:'));

  // 보는 사람 한 명에게 보낼 수 있는 최대 비트레이트(bps)
  function capNow() {
    const base = (+ST.sbr || 6000) * 1000;
    const n = Math.max(1, viewers().length);
    let cap = base;
    if (ST.sad && n > 1) cap = Math.max(1500000, Math.min(base, Math.min(base * 1.6, 16000000) / n));
    return Math.round(cap * ctl.mul);
  }

  // ---------- 처음부터 높은 화질: SDP 에 비디오 비트레이트 힌트 ----------
  function patchSection(lines, hint) {
    if (!lines[0] || !lines[0].startsWith('m=video')) return lines;
    const target = new Set();
    lines.forEach((l) => {
      const m = /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1|H265)\//i.exec(l);
      if (m) target.add(m[1]);
    });
    const hasFmtp = new Set();
    lines.forEach((l) => {
      const m = /^a=fmtp:(\d+) /.exec(l);
      if (m && target.has(m[1])) hasFmtp.add(m[1]);
    });
    const out = [];
    for (const l of lines) {
      let m = /^a=fmtp:(\d+) (.*)$/.exec(l);
      if (m && target.has(m[1])) {
        out.push(l.includes('x-google-max-bitrate') ? l : l + ';' + hint);
        continue;
      }
      out.push(l);
      m = /^a=rtpmap:(\d+) /.exec(l);
      if (m && target.has(m[1]) && !hasFmtp.has(m[1])) out.push('a=fmtp:' + m[1] + ' ' + hint);
    }
    return out;
  }
  function vhint(sdp, capKbps) {
    try {
      const max = Math.round(capKbps);
      const min = Math.round(Math.min(max * 0.4, 2500));
      const start = Math.round(Math.min(max * 0.75, 5000));
      const hint = 'x-google-min-bitrate=' + min + ';x-google-start-bitrate=' + start + ';x-google-max-bitrate=' + max;
      const out = [];
      let sec = [];
      const flush = () => {
        out.push(...patchSection(sec, hint));
        sec = [];
      };
      for (const ln of sdp.split('\r\n')) {
        if (ln.startsWith('m=') && sec.length) flush();
        sec.push(ln);
      }
      flush();
      return out.join('\r\n');
    } catch (e) {
      return sdp;
    }
  }

  const hq0 = window.hq;
  if (typeof hq0 === 'function') {
    window.hq = function () {
      const s = hq0.apply(this, arguments);
      return ST.sad ? vhint(s, capNow() / 1000) : s;
    };
  }
  // 보내는 쪽이 받는 응답(answer)에도 같은 힌트를 넣어요
  const sig0 = window.sig;
  if (typeof sig0 === 'function') {
    window.sig = function (from, d) {
      try {
        if (ST.sad && d && d.k === 'v' && d.sdp && d.sdp.sdp && pcs['to:' + from]) {
          d = { ...d, sdp: { type: d.sdp.type, sdp: vhint(d.sdp.sdp, capNow() / 1000) } };
        }
      } catch (e) {}
      return sig0.call(this, from, d);
    };
  }

  // ---------- 보내는 설정 ----------
  window.tuneShare = async function (p) {
    const cap = capNow();
    for (const s of p.getSenders()) {
      if (!s.track) continue;
      const r = s.getParameters();
      if (!r.encodings || !r.encodings.length) r.encodings = [{}];
      const e = r.encodings[0];
      if (s.track.kind === 'video') {
        e.maxBitrate = cap;
        e.maxFramerate = ctl.fps || +ST.sfps;
        e.scaleResolutionDownBy = ctl.scale;
        e.priority = 'high';
        e.networkPriority = 'high';
        r.degradationPreference = ST.shint === 'detail' ? 'maintain-resolution' : ST.sad ? 'balanced' : 'maintain-framerate';
      } else {
        e.maxBitrate = 192000;
        e.priority = 'high';
      }
      await s.setParameters(r).catch(() => {});
    }
  };

  // ---------- 자동 조절 (2.5초마다 상태를 보고 조금씩 조절) ----------
  const FPS_STEPS = [60, 45, 30, 24, 15];
  let calm = 0;
  let cpuHits = 0;
  let bwHits = 0;
  async function adapt() {
    if (!sharing || !ST.sad) {
      ctl.fps = 0;
      ctl.scale = 1;
      ctl.mul = 1;
      calm = cpuHits = bwHits = 0;
      return;
    }
    const ps = viewers()
      .map((k) => pcs[k])
      .filter((p) => p && p.connectionState === 'connected');
    if (!ps.length) return;
    let cpu = false;
    let bw = false;
    for (const p of ps) {
      let rep;
      try {
        rep = await p.getStats();
      } catch (e) {
        continue;
      }
      rep.forEach((s) => {
        if (s.type === 'outbound-rtp' && s.kind === 'video') {
          if (s.qualityLimitationReason === 'cpu') cpu = true;
          else if (s.qualityLimitationReason === 'bandwidth') bw = true;
        }
      });
    }
    let changed = false;
    cpuHits = cpu ? cpuHits + 1 : 0;
    bwHits = bw && ps.length > 1 ? bwHits + 1 : 0;
    if (cpuHits >= 2) {
      // 컴퓨터가 힘들어해요: 프레임 → 해상도 순서로 낮춰요
      cpuHits = 0;
      calm = 0;
      const cur = ctl.fps || +ST.sfps;
      const nxt = FPS_STEPS.find((f) => f < cur);
      if (nxt && nxt >= 24) {
        ctl.fps = nxt;
        changed = true;
      } else if (ctl.scale < 2) {
        ctl.scale = Math.min(2, +(ctl.scale + 0.25).toFixed(2));
        changed = true;
      }
    } else if (bwHits >= 3) {
      // 여러 명에게 보내느라 업로드가 모자라요: 한 명에게 보내는 양을 줄여요
      bwHits = 0;
      calm = 0;
      if (ctl.mul > 0.45) {
        ctl.mul = +(ctl.mul * 0.85).toFixed(3);
        changed = true;
      }
    } else if (!cpu && !bw) {
      calm++;
      if (calm >= 8) {
        // 한동안 괜찮았으면 조금씩 되돌려요
        calm = 0;
        if (ctl.scale > 1) {
          ctl.scale = Math.max(1, +(ctl.scale - 0.25).toFixed(2));
          changed = true;
        } else if (ctl.fps && ctl.fps < +ST.sfps) {
          ctl.fps = FPS_STEPS.slice().reverse().find((f) => f > ctl.fps && f <= +ST.sfps) || +ST.sfps;
          changed = true;
        } else if (ctl.mul < 1) {
          ctl.mul = Math.min(1, +(ctl.mul * 1.1).toFixed(3));
          changed = true;
        }
      }
    } else {
      calm = 0;
    }
    if (changed) for (const p of ps) await window.tuneShare(p);
  }
  setInterval(() => {
    adapt().catch(() => {});
  }, 2500);

  // ---------- 끊기면 다시 연결 ----------
  const shareTo0 = window.shareTo;
  if (typeof shareTo0 === 'function') {
    window.shareTo = async function (id) {
      const r = await shareTo0.apply(this, arguments);
      watch(id);
      return r;
    };
  }
  function watch(id) {
    const key = 'to:' + id;
    const p = pcs[key];
    if (!p || p.__w) return;
    p.__w = 1;
    let t = null;
    let tries = 0;
    const rebuild = () => {
      if (!sharing || pcs[key] !== p || tries++ >= 4) return;
      window.shareTo(id);
    };
    p.addEventListener('connectionstatechange', () => {
      clearTimeout(t);
      const st = p.connectionState;
      if (st === 'connected') {
        tries = 0;
        return;
      }
      if (!sharing || pcs[key] !== p) return;
      if (st === 'failed') t = setTimeout(rebuild, 800);
      else if (st === 'disconnected') t = setTimeout(rebuild, 4500);
    });
  }

  // ---------- 받는 쪽: 버퍼를 조금 늘려서 덜 끊겨 보이게 ----------
  const pcS0 = window.pcS;
  if (typeof pcS0 === 'function') {
    window.pcS = function (from) {
      const had = pcs[from + ':s'];
      const p = pcS0.apply(this, arguments);
      if (!had) {
        p.addEventListener('track', (e) => {
          if (!ST.sad) return;
          try {
            e.receiver.jitterBufferTarget = 250;
          } catch (err) {}
          try {
            e.receiver.playoutDelayHint = 0.25;
          } catch (err) {}
        });
      }
      return p;
    };
  }

  window.__vrShare = { vhint, capNow, ctl, adapt };
})();
