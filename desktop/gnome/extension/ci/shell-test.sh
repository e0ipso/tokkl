#!/usr/bin/env bash
# Packs and installs the extension, then runs it in a headless GNOME Shell
# against mock-timer.js: shell-check.js drives the panel button and
# prefs-check.js the preferences. check.sh runs this in a container, as an
# unprivileged user inside dbus-run-session, with the repository at REPO.
#
#   shell-test.sh REPO [--service TOKKL_TIMERD]
#
# With --service it runs realservice-check.js instead, against that
# tokkl-timerd program and a GNOME Keyring of its own; realservice.sh runs
# it that way, with TOKKL_GNOME_FIXTURE naming a real Tokkl server.

set -euo pipefail

usage() {
    echo "usage: $0 REPO [--service TOKKL_TIMERD]" >&2
    exit 2
}
case $# in
    1) timerd="" ;;
    3) [ "$2" = "--service" ] && [ -x "$3" ] || usage; timerd="$3" ;;
    *) usage ;;
esac
repo="$1"
source_dir="$repo/desktop/gnome/extension"
ci="$source_dir/ci"
uuid="$(sed -n 's/^ *"uuid": *"\([^"]*\)".*/\1/p' "$source_dir/metadata.json")"
probe="probe@tokkl.test"
work="$(mktemp -d)"
extensions="$HOME/.local/share/gnome-shell/extensions"

[ -n "${XDG_RUNTIME_DIR:-}" ] || { echo "error: XDG_RUNTIME_DIR is not set" >&2; exit 2; }

shell_version="$(gnome-shell --version | grep -o '[0-9][0-9]*' | head -1)"
echo "== GNOME Shell $(gnome-shell --version | sed 's/GNOME Shell //'), GJS $(gjs --version | sed 's/gjs //')"

pids=()
# Seconds a process gets to stop after SIGTERM before it gets SIGKILL.
stop_grace=15

# True while the process runs. A zombie has stopped, so it does not count.
# The images lack ps, so this reads /proc.
running() {
    local stat
    stat="$(cat "/proc/$1/stat" 2>/dev/null)" || return 1
    stat="${stat##*) }"
    [ "${stat%% *}" != Z ]
}

# shellcheck disable=SC2329  # run by the EXIT trap
cleanup() {
    local pid deadline
    for pid in "${pids[@]}"; do
        kill "$pid" 2>/dev/null || true
    done
    # The headless GNOME Shell sometimes blocks in its shutdown after
    # SIGTERM and never exits, and an unbounded wait then holds the job
    # until the CI time limit. The checks have finished by now.
    deadline=$((SECONDS + stop_grace))
    for pid in "${pids[@]}"; do
        while running "$pid" && [ "$SECONDS" -lt "$deadline" ]; do
            sleep 0.2
        done
        if running "$pid"; then
            echo "warning: $(cat "/proc/$pid/comm" 2>/dev/null) (pid $pid) did not stop" \
                "within ${stop_grace}s of SIGTERM; sending SIGKILL" >&2
            kill -KILL "$pid" 2>/dev/null || true
        fi
    done
    wait 2>/dev/null || true
}
trap cleanup EXIT

echo "== pack"
# The checkout is read-only here, and the interface description lives in
# desktop/gnome/dbus, so the extension is packed from a copy with the file
# beside its modules, as scripts/pack-extension.sh packs it.
interface="$repo/desktop/gnome/dbus/org.tokkl.Timer1.xml"
cp -a "$source_dir" "$work/source"
cp "$interface" "$work/source/"
gnome-extensions pack "$work/source" --force --out-dir="$work" \
    --extra-source=compat.js --extra-source=indicator.js --extra-source=instanceurl.js \
    --extra-source=menumodel.js \
    --extra-source=projectindicator.js --extra-source=projectindicatorview.js \
    --extra-source=timer1.js --extra-source=timer1proxy.js --extra-source=timerrequests.js --extra-source=typedsecret.js \
    --extra-source=org.tokkl.Timer1.xml \
    --extra-source=tokkl.png --extra-source=tokkl-symbolic.symbolic.png \
    --extra-source=hourglass.svg --extra-source=hourglass-symbolic.svg
zip="$work/$uuid.shell-extension.zip"
contents="$(unzip -Z1 "$zip" | sort)"
echo "$contents"
for file in metadata.json extension.js compat.js indicator.js instanceurl.js menumodel.js \
            projectindicator.js projectindicatorview.js \
            timer1.js timer1proxy.js timerrequests.js typedsecret.js org.tokkl.Timer1.xml prefs.js stylesheet.css \
            tokkl.png tokkl-symbolic.symbolic.png hourglass.svg hourglass-symbolic.svg \
            schemas/org.gnome.shell.extensions.tokkl.gschema.xml; do
    grep -qx "$file" <<<"$contents" || { echo "error: the package lacks $file" >&2; exit 1; }
done
if grep -q '^legacyactions.js$\|^legacylimits.js$' <<<"$contents"; then
    echo "error: the package still has a fallback for an older tokkl-timerd" >&2
    exit 1
fi
if grep -q '^tests/\|^ci/' <<<"$contents"; then
    echo "error: the package contains tests or CI files" >&2
    exit 1
fi
gnome-extensions install --force "$zip"
# The install compiles the settings schema.
[ -f "$extensions/$uuid/schemas/gschemas.compiled" ] \
    || { echo "error: the install did not compile the settings schema" >&2; exit 1; }

# A second extension, for this check only, that turns on unsafe mode so
# shell-check.js may use org.gnome.Shell.Eval.
install -d "$extensions/$probe"
printf '{"uuid": "%s", "name": "Eval probe", "description": "Test only", "shell-version": ["%s"]}\n' \
    "$probe" "$shell_version" > "$extensions/$probe/metadata.json"
cat > "$extensions/$probe/extension.js" <<'EOF'
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class Probe extends Extension {
    enable() {
        global.context.unsafe_mode = true;
    }

    disable() {
        global.context.unsafe_mode = false;
    }
}
EOF

gsettings set org.gnome.shell enabled-extensions "['$uuid', '$probe']"
gsettings set org.gnome.shell disable-extension-version-validation false

start_mock() {
    echo "== mock org.tokkl.Timer1"
    gjs -m "$ci/mock-timer.js" "$interface" &
    pids+=($!)
    gdbus wait --session --timeout 30 org.tokkl.Timer1
}
if [ -n "$timerd" ]; then
    # A keyring of its own, unlocked with a throwaway password, where
    # tokkl-timerd's Configure stores the token. It starts before the Shell,
    # so nothing activates a locked one first.
    echo "== GNOME Keyring"
    printf '%s' test-only-password \
        | gnome-keyring-daemon --foreground --components=secrets --unlock > "$work/keyring.log" 2>&1 &
    pids+=($!)
    gdbus wait --session --timeout 30 org.freedesktop.secrets
fi
echo "== headless GNOME Shell"
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 > "$work/shell.log" 2>&1 &
pids+=($!)
gdbus wait --session --timeout 60 org.gnome.Shell

status=0
if [ -n "$timerd" ]; then
    # realservice-check.js starts tokkl-timerd itself, after the extension
    # is up, and stops it last.
    echo "== real tokkl-timerd"
    gjs -m "$ci/realservice-check.js" "$uuid" "$timerd" || status=1
else
    # shell-check.js starts the mock itself, after it has checked the button
    # without one, and stops it last.
    gjs -m "$ci/shell-check.js" "$uuid" "$ci/mock-timer.js" "$interface" \
        || status=1

    start_mock
    echo "== preferences"
    WAYLAND_DISPLAY=wayland-0 gjs -m "$ci/prefs-check.js" "$uuid" || status=1
fi

if grep -E 'JS ERROR|JS WARNING' "$work/shell.log" || grep -i "$uuid\|tokkl" "$work/shell.log"; then
    echo "error: GNOME Shell logged the messages above" >&2
    status=1
fi
if [ "$status" -ne 0 ]; then
    echo "== GNOME Shell log"
    cat "$work/shell.log"
fi
exit "$status"
