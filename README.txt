보이스룸 업데이트 파일
(가입된 이름 게스트 차단 · 표시이름 · 친구 · 친구만 입장 방)

올리는 순서 (GitHub 저장소 Jay701950/Vocieroom)
1) static 폴더에 guard.js, profile.js, friends.js 올리기 (없으면 새 파일, 있으면 덮어쓰기)
2) 저장소 맨 위의 Cargo.toml 덮어쓰기
3) src 폴더의 main.rs 덮어쓰기  ← 반드시 마지막에
4) Firebase 콘솔 → Firestore → 규칙: firestore.rules 내용으로 전부 교체하고 게시(Publish)

index.html, admin.html, Dockerfile 은 그대로 두세요. (이 압축파일에는 들어 있지 않아요)
