#!/bin/bash
set -euo pipefail
umask 077

root=/srv/boundless
volume=/var/lib/boundless-team
workspace=$volume/workspace
port=${BOUNDLESS_TEAM_PORT:-29664}
origin=${BOUNDLESS_TEAM_ORIGIN:-}

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

[[ $port =~ ^[1-9][0-9]{3,4}$ ]] && (( port >= 1024 && port <= 65535 )) || fail '请检查团队版端口。'
local_host=127.0.0.1:$port
url=http://$local_host
host=$local_host
if [[ -n $origin ]]; then
    origin=${origin%/}
    [[ $origin =~ ^https://[a-z0-9.-]+(:[0-9]{1,5})?$ && $port != 29663 ]] || fail '请检查 HTTPS 站点地址和 Web 端口。'
    host=${origin#https://}
fi

mode() {
    curl -q --noproxy '*' -fs --max-time 3 -H "Host: $1" "$url/mode.json" |
        jq -se --argjson ready "$2" 'length == 1 and (.[0] |
            .team == true and .lab == false and .claim == false and .ready == $ready)' >/dev/null
}

(( $# <= 1 )) || fail '只支持 init、serve 和 health。'
case ${1:-serve} in
    health)
        mode "$host" true
        if [[ -f $root/team/worker.py ]]; then
            # Probe a POST-only route without invoking the model.
            sockets=(/tmp/bl-team-*/ai.sock)
            [[ ${#sockets[@]} == 1 && -S ${sockets[0]} ]] || exit 1
            status=$(curl -q --noproxy '*' -s --max-time 3 --unix-socket "${sockets[0]}" \
                -H "Host: $host" -o /dev/null -w '%{http_code}' "$url/api/ai")
            [[ $status == 405 ]] || exit 1
        fi
        exit 0
        ;;
    init|serve) ;;
    *) fail '只支持 init、serve 和 health。' ;;
esac

# Keep the descriptor open across exec so only one main service can own a volume.
[[ -w $volume && ! -L $volume ]] && mountpoint -q "$volume" || fail '请挂载可写的团队版专用卷。'
exec 9<"$volume"
flock -n 9 || fail '团队数据卷已有进程在使用。'

check_workspace() {
    [[ -d $1 && ! -L $1 && -d $1/files && ! -L $1/files ]] ||
        fail '未找到团队工作区。请先核对卷名，只有新卷才需要执行 init。'
    for db in "$1/team.sqlite3" "$1/files/notebook.sqlite3"; do
        [[ -f $db && -s $db && ! -L $db ]] || fail '团队数据库不完整，请核对挂载和备份。'
    done
}

if [[ ${1:-serve} == serve ]]; then
    check_workspace "$workspace"
    set -- boundless-team --root "$root" --data "$workspace" --web-port "$port" --container-web
    if [[ -n $origin ]]; then
        set -- "$@" --origin "$origin" --cli-port 29663
    fi
    if [[ -f $root/team/worker.py ]]; then
        set -- "$@" --ai-python /usr/local/bin/python3
    fi
    exec "$@"
fi

shopt -s dotglob nullglob
entries=("$volume"/*)
(( ${#entries[@]} == 0 )) || fail '只允许在空卷上创建所有者，现有数据保持原样。'
[[ -t 0 && -t 2 ]] || fail '请使用交互终端执行 init。'
unset account display password repeat
tty_state=$(stty -g)
trap 'stty "$tty_state"' EXIT
trap 'exit 1' HUP INT TERM
stty -echo
IFS= read -r -p '账号 ' account
printf '\n' >&2
IFS= read -r -p '显示名称 ' display
printf '\n' >&2
IFS= read -r -p '密码（至少 12 个字符） ' password
printf '\n' >&2
IFS= read -r -p '确认密码 ' repeat
printf '\n' >&2
stty "$tty_state"
trap - EXIT HUP INT TERM
[[ $password == "$repeat" && -n $password ]] || fail '请两次输入相同的密码。'

# Only the new, private staging directory may be removed on failure.
pid=
staging=$(mktemp -d "$volume/.setup.XXXXXXXX")
cleanup() {
    if [[ -n $pid ]]; then
        kill -TERM "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    fi
    if [[ -n $staging ]]; then
        rm -rf -- "$staging"
    fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Omit --container-web and the AI worker during setup. Only loopback can reach it.
boundless-team --root "$root" --data "$staging" --port "$port" &
pid=$!
for (( attempt=0; attempt<100; attempt++ )); do
    kill -0 "$pid" 2>/dev/null || fail '初始化进程已退出。'
    if mode "$local_host" false; then break; fi
    sleep 0.1
done
(( attempt < 100 )) || fail '初始化进程未就绪。'
builtin printf '%s\n' "$account" "$display" "$password" |
    jq -Rn '{action:"setup",username:input,name:input,password:input}' |
    curl -q --noproxy '*' -fs --max-time 60 -H "Origin: $url" -H 'X-Boundless: 1' \
        -H 'Content-Type: application/json' --data-binary @- "$url/api/team" |
    jq -se 'length == 1 and .[0].ok == true' >/dev/null || fail '所有者创建失败，请核对账号、显示名称和密码。'
unset password repeat
mode "$local_host" true || fail '无法验证所有者。'
kill -TERM "$pid"
wait "$pid"
pid=
check_workspace "$staging"
mv -nT -- "$staging" "$workspace"
[[ ! -e $staging ]] || fail '工作区已存在。'
staging=
printf '%s\n' '团队工作区已创建。'
