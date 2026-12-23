#!/bin/sh
# orca-ssh.sh: ssh from an Orca pane (plain, or from local tmux) to a host and keep agent state on this pane's key.
#
# Orca's agent hooks post to 127.0.0.1:$ORCA_AGENT_HOOK_PORT with ORCA_PANE_KEY. Plain ssh carries neither, so an
# agent started on the remote host reports nowhere. This script gives the remote shell this pane's hook variables and
# a reverse forward of Orca's hook port, then starts tmux (or a login shell) there. No sshd change is needed.
#
#   scripts/orca-ssh.sh [options] <host>
#
#   --no-tmux        a plain remote login shell instead of tmux
#   --session NAME   remote tmux session name (default: orca)
#   --check          only run the pre-checks and the forward probe, no shell
#   -h, --help       this text
#
# Run it inside the Orca pane whose key should show the remote agent (also inside local tmux in that pane).
# Two panes to the same host need their own --session NAME each. With the default name the second pane attaches to
# the first pane's session, and its key stays empty (the agent reports to the first pane's key).
# The remote host needs Orca's hook scripts and the Claude / Codex hook config (present when Orca runs there), tmux,
# and curl. Start Codex there with `codex --no-daemon`.
#
# Security: the hook token never appears in argv (local or remote), is never printed or logged, and is not stored on
# the remote after the shell starts (it lives only in that shell's and tmux's environment). The forward is bound to
# the remote's 127.0.0.1: other users on that host can reach the port, but every hook needs the token. Use it on hosts
# you trust. ORCA_AGENT_HOOK_ENDPOINT is not sent: the remote hook script would source the remote host's own Orca
# file, which overrides port and token.

set -eu

host=
use_tmux=1
session=orca
check_only=

while [ $# -gt 0 ]; do
  case "$1" in
    --no-tmux) use_tmux= ;;
    --session) shift; session=${1:?--session needs a name} ;;
    --check) check_only=1 ;;
    -h|--help) sed -n '2,/^$/s/^# \{0,1\}//p' "$0"; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) host=$1 ;;
  esac
  shift
done

[ -n "$host" ] || { echo "usage: $0 [options] <host>" >&2; exit 2; }
case "$session" in *[!A-Za-z0-9_.-]*|'') echo "session name: letters, digits, _ . - only" >&2; exit 2 ;; esac

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# --- 1. This pane's hook env --------------------------------------------------
[ -n "${ORCA_PANE_KEY:-${ORCA_AGENT_PANE:-}}" ] || die "no ORCA_PANE_KEY: run this inside an Orca terminal pane (or local tmux with update-environment)"
pane_key=${ORCA_PANE_KEY:-$ORCA_AGENT_PANE}

# Fresh port/token: the endpoint file is what Orca's own hooks source on every call.
if [ -n "${ORCA_AGENT_HOOK_ENDPOINT:-}" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then
  # shellcheck disable=SC1090
  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :
fi
[ -n "${ORCA_AGENT_HOOK_PORT:-}" ] || die "no ORCA_AGENT_HOOK_PORT (is Orca running?)"
[ -n "${ORCA_AGENT_HOOK_TOKEN:-}" ] || die "no ORCA_AGENT_HOOK_TOKEN"
local_port=$ORCA_AGENT_HOOK_PORT

topology='ssh from a pane'
[ -z "${TMUX:-}" ] || topology='ssh from tmux in a pane'

# Random remote port in 20000-59999 (no bash $RANDOM).
remote_port=$(( 20000 + $(od -An -N2 -tu2 /dev/urandom | tr -d ' ') % 40000 ))

# --- 2. ssh master with the reverse forward ------------------------------------
ctl_dir=$(mktemp -d "${TMPDIR:-/tmp}/orca-ssh.XXXXXX")
chmod 700 "$ctl_dir"
ctl="$ctl_dir/ctl"
cleanup() {
  ssh -S "$ctl" -O exit "$host" >/dev/null 2>&1 || :
  rm -rf "$ctl_dir"
}
trap cleanup EXIT INT TERM

say "== $host: hook port $local_port -> remote 127.0.0.1:$remote_port"
ssh -fN -M -S "$ctl" \
  -o ControlPersist=no -o ExitOnForwardFailure=yes \
  -R "127.0.0.1:$remote_port:127.0.0.1:$local_port" \
  "$host" || die "ssh master or reverse forward failed"

rsh() { ssh -S "$ctl" "$host" "$@"; }

# --- 3. Remote pre-checks (no secrets involved) --------------------------------
say "== remote pre-checks"
rsh "RPORT=$remote_port sh -s" <<'REMOTE' || :
# Non-interactive ssh has a bare PATH: take the login shell's (claude, codex in ~/.local/bin).
lp=$("${SHELL:-/bin/sh}" -lic 'printf %s "$PATH"' 2>/dev/null) && [ -n "$lp" ] && PATH=$lp
ok() { printf '  ok    %s\n' "$*"; }
no() { printf '  MISS  %s\n' "$*"; }
info() { printf '  info  %s\n' "$*"; }
[ -x "$HOME/.orca/agent-hooks/claude-hook.sh" ] && ok "Orca claude hook script" || no "Orca claude hook script (~/.orca/agent-hooks/claude-hook.sh)"
[ -x "$HOME/.orca/agent-hooks/codex-hook.sh" ] && ok "Orca codex hook script" || no "Orca codex hook script"
grep -q 'orca/agent-hooks/claude-hook' "$HOME/.claude/settings.json" 2>/dev/null && ok "Claude settings call the Orca hook" || no "Claude settings do not call the Orca hook"
grep -q 'orca' "$HOME/.codex/hooks.json" 2>/dev/null && ok "Codex hooks.json mentions Orca" || no "Codex hooks.json has no Orca hook"
command -v claude >/dev/null 2>&1 && ok "claude $(claude --version 2>/dev/null | head -1)" || info "claude not on PATH"
command -v codex >/dev/null 2>&1 && ok "$(codex --version 2>/dev/null | head -1)" || info "codex not on PATH"
command -v curl >/dev/null 2>&1 && ok "curl" || no "curl (hooks post with curl)"
if command -v tmux >/dev/null 2>&1; then
  ok "$(tmux -V)"
  ue=$(tmux show-options -g update-environment 2>/dev/null || tmux -L orca-ssh-probe -f "$HOME/.tmux.conf" start-server \; show-options -g update-environment 2>/dev/null; tmux -L orca-ssh-probe kill-server 2>/dev/null)
  case "$ue" in *ORCA_PANE_KEY*) ok "tmux update-environment has ORCA_PANE_KEY" ;; *) no "tmux update-environment lacks ORCA_* (see docs/assets/tmux-example.conf)" ;; esac
  case "$ue" in *ORCA_AGENT_HOOK_PORT*) : ;; *) info "update-environment lacks ORCA_AGENT_HOOK_PORT (Codex needs it)" ;; esac
  case "$ue" in *ORCA_AGENT_HOOK_ENDPOINT*) : ;; *) info "update-environment lacks ORCA_AGENT_HOOK_ENDPOINT: an existing session may keep the remote Orca's endpoint" ;; esac
  tmux ls 2>/dev/null | sed 's/^/  info  existing session: /' || :
else
  no "tmux"
fi
if [ -r /etc/ssh/sshd_config ]; then
  grep -qsE '^[[:space:]]*AcceptEnv.*ORCA_' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null \
    && info "sshd AcceptEnv ORCA_* is set (SendEnv recipe possible)" \
    || info "sshd has no AcceptEnv ORCA_* (not needed)"
fi
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$RPORT/" 2>/dev/null) || code=000
case "$code" in 000) no "forward: nothing answers on 127.0.0.1:$RPORT" ;; *) ok "forward reaches Orca's hook server (HTTP $code, no token sent)" ;; esac
REMOTE

[ -z "$check_only" ] || { say "== --check: done"; exit 0; }

# --- 4. Env file over stdin, then the interactive shell ------------------------
rdir=$(rsh 'umask 077; d=$(mktemp -d "${TMPDIR:-/tmp}/orca-ssh.XXXXXX") && printf %s "$d"') || die "remote mktemp failed"
case "$rdir" in /*) ;; *) die "unexpected remote dir: $rdir" ;; esac

q() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
{
  printf 'export ORCA_PANE_KEY=%s\n' "$(q "$pane_key")"
  printf 'export ORCA_AGENT_HOOK_PORT=%s\n' "$remote_port"
  printf 'export ORCA_AGENT_HOOK_TOKEN=%s\n' "$(q "$ORCA_AGENT_HOOK_TOKEN")"
  for v in ORCA_AGENT_PANE ORCA_TAB_ID ORCA_WORKTREE_ID ORCA_WORKSPACE_ID ORCA_AGENT_HOOK_ENV ORCA_AGENT_HOOK_VERSION ORCA_AGENT_HOOK_TRANSPORT; do
    eval "val=\${$v:-}"
    [ -z "$val" ] || printf 'export %s=%s\n' "$v" "$(q "$val")"
  done
  printf 'unset ORCA_AGENT_HOOK_ENDPOINT\n'
} | rsh "umask 077; cat > '$rdir/env'" || die "could not send the env file"

if [ -n "$use_tmux" ]; then
  # -e: blank the remote Orca's endpoint in case the tmux server's global env has it
  # (it would override port and token). Only applies when the session is new.
  start="tmux new-session -A -s $session -e ORCA_AGENT_HOOK_ENDPOINT="
else
  start='exec "${SHELL:-/bin/sh}" -l'
fi

cat <<BANNER

== $topology to $host. Agents started in the remote shell report to THIS pane's key.
   Remote shell: $( [ -n "$use_tmux" ] && echo "tmux session '$session'" || echo "plain login shell" )
   Start claude, or codex --no-daemon, there. Leave with 'exit' (tmux: detach or exit); the forward closes with this script.

BANNER

# -t for a tty. The remote shell sources the env, deletes the file and dir, starts.
ssh -S "$ctl" -t "$host" ". '$rdir/env'; rm -rf '$rdir'; $start" || :

say "== closed. The remote tmux session (if any) keeps the env; kill it with: ssh $host tmux kill-session -t $session"
