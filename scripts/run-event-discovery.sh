#!/bin/zsh -l
# CSC Event Discovery — Weekly launchd + Local AI runner
# Fires every Monday 08:30 (and catches up on wake via launchd StartCalendarInterval),
# logs to logs/event-discovery.log (gitignored)
# LaunchAgent: ~/Library/LaunchAgents/com.cyberscotlandconnect.event-discovery.plist

set -euo pipefail

# Ensure full user environment and PATH under non-interactive cron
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
LOG_FILE="$LOG_DIR/event-discovery.log"
BUN_BIN="$HOME/Projects/LifeOS/local-bun/bin/bun"
GH_BIN="/opt/homebrew/bin/gh"
OSASCRIPT_BIN="/usr/bin/osascript"

# Fallbacks if binaries are not at standard paths
if [ ! -x "$BUN_BIN" ]; then
  BUN_BIN="$(which bun 2>/dev/null || echo 'bun')"
fi
if [ ! -x "$GH_BIN" ]; then
  GH_BIN="$(which gh 2>/dev/null || echo 'gh')"
fi
if [ ! -x "$OSASCRIPT_BIN" ]; then
  OSASCRIPT_BIN="$(which osascript 2>/dev/null || echo 'osascript')"
fi

# Ensure GitHub CLI token is populated for headless non-interactive git authentication
export GIT_TERMINAL_PROMPT=0
if [ -z "${GH_TOKEN:-}" ]; then
  export GH_TOKEN="$("$GH_BIN" auth token 2>/dev/null || true)"
fi
if [ -n "${GH_TOKEN:-}" ]; then
  "$GH_BIN" auth setup-git >/dev/null 2>&1 || true
fi

mkdir -p "$LOG_DIR"

echo "========================================" >> "$LOG_FILE"
echo "Run started: $(date '+%Y-%m-%d %H:%M:%S')" >> "$LOG_FILE"
echo "========================================" >> "$LOG_FILE"

cd "$REPO_DIR"

BRANCH="auto/events-$(date '+%Y-%m-%d')"
echo "Preparing branch: $BRANCH" >> "$LOG_FILE"

ORIG_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'main')"
cleanup_branch() {
  local current
  current="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
  if [ -n "$ORIG_BRANCH" ] && [ "$ORIG_BRANCH" != "HEAD" ] && [ "$current" != "$ORIG_BRANCH" ]; then
    git checkout "$ORIG_BRANCH" >> "$LOG_FILE" 2>&1 || true
  fi
}
trap cleanup_branch EXIT

# Abort cleanly if pre-existing uncommitted changes exist under src/content/events/
if [ -n "$(git status --porcelain src/content/events/ 2>/dev/null || true)" ]; then
  echo "⚠️ Skipping run: pre-existing uncommitted changes found in src/content/events/." >> "$LOG_FILE"
  "$OSASCRIPT_BIN" -e "display notification \"Skipped event discovery: uncommitted changes exist in src/content/events/.\" with title \"CSC Event Discovery\" sound name \"Basso\"" 2>/dev/null || true
  exit 0
fi

# Fetch origin/main explicitly; never branch off stale local state
if ! git fetch origin main >> "$LOG_FILE" 2>&1; then
  echo "Failed to fetch origin/main; aborting discovery run." >> "$LOG_FILE"
  "$OSASCRIPT_BIN" -e "display notification \"Event discovery failed: could not fetch origin/main.\" with title \"CSC Event Discovery\" sound name \"Basso\"" 2>/dev/null || true
  exit 1
fi

# Best-effort fast-forward local main only when safe (never disturb unpushed commits)
if git merge-base --is-ancestor main origin/main 2>/dev/null; then
  if [ "$ORIG_BRANCH" = "main" ]; then
    if [ -z "$(git status --porcelain 2>/dev/null || true)" ]; then
      git merge --ff-only origin/main >> "$LOG_FILE" 2>&1 || true
    else
      echo "Local main is behind origin/main but working tree is dirty; skipping local main ff-merge." >> "$LOG_FILE"
    fi
  else
    git fetch origin main:main >> "$LOG_FILE" 2>&1 || true
  fi
else
  echo "Local main has unpushed commits relative to origin/main; skipping local main update." >> "$LOG_FILE"
fi

# Branch directly from origin/main so automated PRs never carry unpushed local commits
git checkout -B "$BRANCH" origin/main >> "$LOG_FILE" 2>&1

# 1. Deterministic + Local Ollama AI/NLP Feed & Seed Discovery
echo "Executing deterministic + Local AI/NLP feed discovery..." >> "$LOG_FILE"
"$BUN_BIN" run discover >> "$LOG_FILE" 2>&1 || true

# 2. Check for new event files
NEW_FILES=$(git status --porcelain src/content/events/ 2>/dev/null || true)

if [ -n "$NEW_FILES" ]; then
  echo "New events found on disk:" >> "$LOG_FILE"
  echo "$NEW_FILES" >> "$LOG_FILE"
  
  echo "Verifying test suite, site build & lint..." >> "$LOG_FILE"
  if "$BUN_BIN" test >> "$LOG_FILE" 2>&1 && "$BUN_BIN" run build >> "$LOG_FILE" 2>&1 && "$BUN_BIN" run lint >> "$LOG_FILE" 2>&1; then
    echo "Verification passed (tests, build & lint clean)." >> "$LOG_FILE"
    
    git add src/content/events/ >> "$LOG_FILE" 2>&1
    git commit -m "feat(events): auto-discovered Scottish cyber events ($(date '+%Y-%m-%d'))" >> "$LOG_FILE" 2>&1
    
    if [ -z "${GH_TOKEN:-}" ]; then
      echo "⚠️ Skipping push for $BRANCH: GH_TOKEN unavailable (macOS Keychain likely locked during headless launchd run). Run 'git push -u origin $BRANCH' manually or configure a fine-grained GH_TOKEN for headless runs." >> "$LOG_FILE"
      "$OSASCRIPT_BIN" -e "display notification \"Event discovery committed $BRANCH locally (Keychain locked for push).\" with title \"CSC Event Discovery\" sound name \"Basso\"" 2>/dev/null || true
    elif git -c credential.helper= -c "credential.helper=!$GH_BIN auth git-credential" push -u origin "$BRANCH" >> "$LOG_FILE" 2>&1; then
      echo "Pushed branch $BRANCH to origin." >> "$LOG_FILE"
      
      echo "Creating Pull Request via GitHub CLI..." >> "$LOG_FILE"
      PR_URL=$("$GH_BIN" pr create \
        --base main \
        --head "$BRANCH" \
        --assignee "@me" \
        --title "feat(events): auto-discovered Scottish cyber events ($(date '+%Y-%m-%d'))" \
        --body "### 🤖 Auto-Discovered Events ($(date '+%Y-%m-%d'))

The CSC Event Discovery Engine identified and staged new community events:

\`\`\`
$NEW_FILES
\`\`\`

- ✅ Astro site build & schema validation verified clean
- ✅ ESLint passed with 0 errors" 2>&1 || true)
      
      echo "PR status: $PR_URL" >> "$LOG_FILE"
      
      # macOS User Notification
      "$OSASCRIPT_BIN" -e "display notification \"New events discovered! PR created: $BRANCH\" with title \"CSC Event Discovery\" sound name \"Glass\"" 2>/dev/null || true
    else
      echo "Failed to push branch $BRANCH to origin (check network/credentials)." >> "$LOG_FILE"
      "$OSASCRIPT_BIN" -e "display notification \"Event discovery found new events, but git push failed.\" with title \"CSC Event Discovery\" sound name \"Basso\"" 2>/dev/null || true
    fi
  else
    echo "Build or lint failed! Reverting unverified files for safety." >> "$LOG_FILE"
    git checkout -- src/content/events/ >> "$LOG_FILE" 2>&1 || true
    git clean -fd src/content/events/ >> "$LOG_FILE" 2>&1 || true
  fi
else
  echo "No new events discovered from feeds." >> "$LOG_FILE"
  git checkout "$ORIG_BRANCH" >> "$LOG_FILE" 2>&1
  git branch -D "$BRANCH" >> "$LOG_FILE" 2>&1 || true
fi

echo "----------------------------------------" >> "$LOG_FILE"
echo "Run finished: $(date '+%Y-%m-%d %H:%M:%S')" >> "$LOG_FILE"
echo "" >> "$LOG_FILE"

exit 0
