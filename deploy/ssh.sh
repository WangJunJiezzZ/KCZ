# Source from an Actions step with KCZ_DEPLOY_CONNECTION in its environment.
kcz_ssh_dir=$(mktemp -d)
trap 'rm -rf -- "$kcz_ssh_dir"' EXIT
umask 077
jq -er '.key' <<< "$KCZ_DEPLOY_CONNECTION" > "$kcz_ssh_dir/key"
jq -er '.known_hosts' <<< "$KCZ_DEPLOY_CONNECTION" > "$kcz_ssh_dir/known_hosts"
kcz_ssh_target=$(jq -er '.target' <<< "$KCZ_DEPLOY_CONNECTION")
unset KCZ_DEPLOY_CONNECTION

kcz_deploy() {
  ssh -T -i "$kcz_ssh_dir/key" \
    -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o "UserKnownHostsFile=$kcz_ssh_dir/known_hosts" -o ConnectTimeout=15 \
    -o ServerAliveInterval=20 -o ServerAliveCountMax=6 \
    -- "$kcz_ssh_target" "$@"
}
