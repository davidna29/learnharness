#!/bin/bash
# One-click launcher for the LearnHarness LAN server (macOS).
#
# Double-click in Finder (or keep it in the Dock). It starts the SAME
# production server the LAN uses — never a second one against the same
# data/ root (the stores are single-writer).
#
# What it does:
#   1. finds a usable Node even with Finder's minimal PATH;
#   2. refuses to start if :3100 or :8443 is already listening;
#   3. builds only when .next/BUILD_ID is missing;
#   4. runs the runner in the foreground so its URL block stays visible.

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || { echo "Cannot enter $ROOT"; exit 1; }

# Finder's PATH is minimal (/usr/bin:/bin:/usr/sbin:/sbin): Homebrew tools the
# runner needs — mkcert above all — live outside it. Add the usual prefixes
# before anything looks them up.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/sbin:/sbin:$PATH"

pause_on_error() {
	echo
	read -r -n 1 -p "Press any key to close this window…" _ || true
	echo
}

find_node() {
	if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
	local candidate
	# Herd's nvm install is the usual Node on this machine.
	for candidate in "$HOME/Library/Application Support/Herd/config/nvm/versions/node"/*/bin/node; do
		[ -x "$candidate" ] && { echo "$candidate"; return 0; }
	done
	for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
		[ -x "$candidate" ] && { echo "$candidate"; return 0; }
	done
	return 1
}

NODE="$(find_node)" || {
	echo "Node.js was not found."
	echo "Install it, or run 'npm run lan' once from a terminal."
	pause_on_error
	exit 1
}
export PATH="$(dirname "$NODE"):$PATH"

busy_port() {
	if command -v lsof >/dev/null 2>&1; then
		lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
		return $?
	fi
	# Fallback when lsof is not on PATH: a refused/established TCP connect
	# means something already listens there.
	if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then
		exec 3<&- 3>&-
		return 0
	fi
	return 1
}

if busy_port 3100 || busy_port 8443; then
	echo "LearnHarness is already running:"
	for port in 3100 8443; do
		if busy_port "$port"; then
			pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1)"
			echo "  port $port  (pid ${pid:-?})"
		fi
	done
	echo
	echo "Open https://learnharness.test (Mac) or the .local URL (phone)."
	echo "Nothing was started: a second server must never share this data/ root."
	pause_on_error
	exit 0
fi

if [ ! -f "$ROOT/.next/BUILD_ID" ]; then
	echo "No production build found — building first (this takes a minute)…"
	echo
	if ! npm run build; then
		echo
		echo "The build failed. Fix the error above, then run this launcher again."
		pause_on_error
		exit 1
	fi
	echo
fi

echo "Starting the LearnHarness LAN server…"
echo "(Keep this window open. Ctrl+C stops the server.)"
echo
exec "$NODE" scripts/lan.mjs --no-build
