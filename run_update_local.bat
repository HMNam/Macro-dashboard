@echo off
chcp 65001 > nul
echo ==========================================
echo  Macro Dashboard 로컬 자동 갱신 (한국 IP)
echo ==========================================
cd /d "%~dp0"

python scripts\update_feeds.py
if errorlevel 1 (
  echo [오류] Python 실행에 실패했습니다. Python 3 설치 여부를 확인하세요.
  pause
  exit /b 1
)

git add data/feeds/
git diff --cached --quiet
if errorlevel 1 (
  git commit -m "chore: local update feeds including KRX100 PER"
  git pull --rebase
  git push
  echo [완료] 최신 데이터(KRX100 PER 포함)가 GitHub에 반영되었습니다.
) else (
  echo [안내] 새로 바뀐 데이터가 없습니다.
)
pause
