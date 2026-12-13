#!/bin/sh
# 배포 전에 실행: 모든 파일 주소의 ?v= 값을 새로 바꿔 폰 브라우저 캐시에 예전 JS가 남지 않게 한다.
V=$(date +%Y%m%d-%H%M)
cd "$(dirname "$0")"
sed -i -E "s/\?v=[0-9-]+/?v=$V/g" index.html app.js npc-engine.js
echo "version: $V"
