#!/bin/zsh -l
# CSC LinkedIn Promotion — Local Mac mini launchd + Ollama AI runner
# Runs daily:
#   - 09:00 local (slot: morning)   -> CSC meetup countdown check
#   - 14:00 local (slot: afternoon) -> Tue Partner Radar, Thu Community Radar, 1st/15th Evergreen
# Logs to logs/linkedin-promote.log and writes Markdown previews to logs/linkedin-drafts/ (gitignored)
# LaunchAgent: ~/Library/LaunchAgents/com.cyberscotlandconnect.linkedin-promote.plist

set -euo pipefail

SLOT="${1:-all}"

export HOME="/Users/harrymclaren"
export USER="harrymclaren"
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:$HOME/Projects/LifeOS/local-bun/bin:$HOME/.antigravity/antigravity/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

if [ -f "$HOME/.zprofile" ]; then
  source "$HOME/.zprofile" 2>/dev/null || true
fi
if [ -f "$HOME/.zshrc" ]; then
  source "$HOME/.zshrc" 2>/dev/null || true
fi

REPO_DIR="/Users/harrymclaren/Projects/CyberScotlandConnect"
LOG_DIR="$REPO_DIR/logs"
DRAFT_DIR="$LOG_DIR/linkedin-drafts"
CARDS_DIR="$LOG_DIR/linkedin-cards"
LOG_FILE="$LOG_DIR/linkedin-promote.log"
BUN_BIN="$HOME/Projects/LifeOS/local-bun/bin/bun"
OSASCRIPT_BIN="/usr/bin/osascript"

if [ ! -x "$BUN_BIN" ]; then
  BUN_BIN="$(which bun 2>/dev/null || echo 'bun')"
fi
if [ ! -x "$OSASCRIPT_BIN" ]; then
  OSASCRIPT_BIN="$(which osascript 2>/dev/null || echo 'osascript')"
fi

# Resolve LinkedIn & Gemini keys from environment, macOS Keychain, or optional local env file
if [ -f "$HOME/.config/csc/linkedin.env" ]; then
  source "$HOME/.config/csc/linkedin.env" 2>/dev/null || true
fi
if [ -z "${LINKEDIN_ACCESS_TOKEN:-}" ]; then
  LINKEDIN_ACCESS_TOKEN="$(security find-generic-password -w -s LINKEDIN_ACCESS_TOKEN 2>/dev/null || true)"
fi
if [ -z "${GEMINI_API_KEY:-}" ]; then
  GEMINI_API_KEY="$(security find-generic-password -w -s GEMINI_API_KEY 2>/dev/null || true)"
fi
export LINKEDIN_ACCESS_TOKEN="${LINKEDIN_ACCESS_TOKEN:-}"
export GEMINI_API_KEY="${GEMINI_API_KEY:-}"
export LOCAL_AI_MODEL="${LOCAL_AI_MODEL:-qwen2.5:7b}"

mkdir -p "$LOG_DIR" "$DRAFT_DIR" "$CARDS_DIR"

echo "========================================" >> "$LOG_FILE"
echo "Run started: $(date '+%Y-%m-%d %H:%M:%S') (slot: $SLOT)" >> "$LOG_FILE"
echo "========================================" >> "$LOG_FILE"

cd "$REPO_DIR"

# Pull latest main only when working tree is clean so we never disturb local edits
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
if [ "$CURRENT_BRANCH" = "main" ] && [ -z "$(git status --porcelain 2>/dev/null || true)" ]; then
  git pull --ff-only origin main >> "$LOG_FILE" 2>&1 || true
else
  echo "Skipping git pull (branch=$CURRENT_BRANCH or dirty tree)." >> "$LOG_FILE"
fi

# Determine which streams to run for this slot
STREAMS=()
DOW="$(date -u '+%u')"   # 1=Mon ... 7=Sun
DOM="$(date -u '+%d')"   # 01..31

case "$SLOT" in
  morning)
    STREAMS=("csc")
    ;;
  afternoon)
    if [ "$DOW" = "2" ]; then
      STREAMS+=("partners")
    fi
    if [ "$DOW" = "4" ]; then
      STREAMS+=("community")
    fi
    if [ "$DOM" = "01" ] || [ "$DOM" = "15" ]; then
      STREAMS+=("evergreen")
    fi
    ;;
  *)
    STREAMS=("all")
    ;;
esac

if [ "${#STREAMS[@]}" -eq 0 ]; then
  echo "No digest/evergreen stream scheduled for slot=$SLOT (dow=$DOW dom=$DOM). Exiting cleanly." >> "$LOG_FILE"
  exit 0
fi

if [ -n "$LINKEDIN_ACCESS_TOKEN" ]; then
  MODE_FLAG="--live"
  MODE_LABEL="LIVE"
else
  MODE_FLAG="--simulate"
  MODE_LABEL="DRAFT (no Keychain token)"
fi

GEMINI_FLAG=()
if [ -x "$HOME/.local/bin/agy" ]; then
  GEMINI_FLAG=("--gemini-validate")
  GEMINI_LABEL="ON (agy: ${AGY_VALIDATOR_MODEL:-gemini-4-hydrogen-low})"
elif [ -n "$GEMINI_API_KEY" ]; then
  GEMINI_FLAG=("--gemini-validate")
  GEMINI_LABEL="ON (API: gemini-4-hydrogen)"
else
  GEMINI_LABEL="OFF (no agy CLI or GEMINI_API_KEY)"
fi

echo "Mode: $MODE_LABEL | AI Model: $LOCAL_AI_MODEL | Gemini Validator: $GEMINI_LABEL | Streams: ${STREAMS[*]}" >> "$LOG_FILE"

for STREAM in "${STREAMS[@]}"; do
  echo "Running stream=$STREAM..." >> "$LOG_FILE"
  if "$BUN_BIN" run scripts/promote-linkedin.ts "$MODE_FLAG" --ai --stream "$STREAM" --draft-out "$DRAFT_DIR" --cards-out "$CARDS_DIR" "${GEMINI_FLAG[@]}" >> "$LOG_FILE" 2>&1; then
    echo "Stream $STREAM completed cleanly." >> "$LOG_FILE"
    "$OSASCRIPT_BIN" -e "display notification \"LinkedIn $STREAM ($MODE_LABEL) finished cleanly. Drafts in logs/linkedin-drafts/\" with title \"CSC LinkedIn Automation\" sound name \"Glass\"" 2>/dev/null || true
  else
    echo "⚠️ Stream $STREAM exited non-zero — check $LOG_FILE" >> "$LOG_FILE"
    "$OSASCRIPT_BIN" -e "display notification \"LinkedIn $STREAM failed — check logs/linkedin-promote.log\" with title \"CSC LinkedIn Automation\" sound name \"Basso\"" 2>/dev/null || true
  fi
done

echo "----------------------------------------" >> "$LOG_FILE"
echo "Run finished: $(date '+%Y-%m-%d %H:%M:%S')" >> "$LOG_FILE"
echo "" >> "$LOG_FILE"

exit 0
