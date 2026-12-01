#!/usr/bin/env bash
# Functional test of `neuronrunner firewall` inside a throwaway privileged
# container (own network namespace, the host firewall is not touched):
#
#   docker run --rm --privileged -v "$PWD/deploy:/deploy:ro" ubuntu:22.04 bash /deploy/tests/firewall-test.sh
set -euo pipefail
apt-get update -qq >/dev/null && apt-get install -y -qq iptables iproute2 iputils-ping conntrack >/dev/null 2>&1
modprobe br_netfilter 2>/dev/null || true; sysctl -qw net.bridge.bridge-nf-call-iptables=1 2>/dev/null || true
sysctl -qw net.ipv4.ip_forward=1

ip link add nrsandbox0 type bridge; ip addr add 172.30.200.1/24 dev nrsandbox0; ip link set nrsandbox0 up
mk_sb() { # name ip
  ip netns add "$1"; ip link add "v$1" type veth peer name "p$1"
  ip link set "p$1" netns "$1"; ip link set "v$1" master nrsandbox0 up
  ip -n "$1" addr add "$2/24" dev "p$1"; ip -n "$1" link set "p$1" up; ip -n "$1" link set lo up
  ip -n "$1" route add default via 172.30.200.1
}
mk_sb sb1 172.30.200.10; mk_sb sb2 172.30.200.11
mk_sb proxy 172.30.200.250   # stands in for the preview proxy container
export NR_SANDBOX_PROXY_IP=172.30.200.250

# "outside world": one public-looking and one private address behind a router hop
ip netns add ext; ip link add vext type veth peer name pext; ip link set pext netns ext
ip addr add 192.0.2.1/30 dev vext; ip link set vext up
ip -n ext addr add 192.0.2.2/30 dev pext; ip -n ext link set pext up; ip -n ext link set lo up
ip -n ext addr add 203.0.113.5/32 dev lo; ip -n ext addr add 10.9.9.9/32 dev lo; ip -n ext addr add 169.254.169.254/32 dev lo
ip -n ext route add default via 192.0.2.1
for a in 203.0.113.5 10.9.9.9 169.254.169.254; do ip route add "$a/32" via 192.0.2.2; done

# Mimic Docker's chain layout
iptables -N DOCKER-USER; iptables -A DOCKER-USER -j RETURN; iptables -A FORWARD -j DOCKER-USER
iptables -P FORWARD ACCEPT

reach() { ip netns exec "$1" ping -c1 -W1 "$2" >/dev/null 2>&1; }
fail=0
expect() { # expect reachable|blocked ns ip label
  if reach "$2" "$3"; then got=reachable; else got=blocked; fi
  if [ "$got" = "$1" ]; then printf 'PASS  %-9s %s -> %s (%s)\n' "$1" "$2" "$3" "$4"
  else printf 'FAIL  expected %s, got %s: %s -> %s (%s)\n' "$1" "$got" "$2" "$3" "$4"; fail=1; fi
}

echo "--- before firewall (everything reachable, proves the topology works)"
expect reachable sb1 203.0.113.5 "internet"
expect reachable sb1 10.9.9.9 "private net"
expect reachable sb1 172.30.200.1 "host"

bash /deploy/neuronrunner firewall
bash /deploy/neuronrunner firewall   # idempotent: must not duplicate rules
[ "$(iptables -S INPUT | grep -c NR-SANDBOX-IN)" = 1 ] || { echo "FAIL duplicate INPUT jump"; fail=1; }
[ "$(iptables -S DOCKER-USER | grep -c NR-SANDBOX-LOCAL)" = 1 ] || { echo "FAIL duplicate LOCAL jump"; fail=1; }
[ "$(iptables -S DOCKER-USER | grep -c NR-SANDBOX-FWD)" = 1 ] || { echo "FAIL duplicate DOCKER-USER jump"; fail=1; }

echo "--- after firewall"
expect reachable sb1 203.0.113.5 "internet still works"
expect blocked   sb1 10.9.9.9 "private network"
expect blocked   sb1 169.254.169.254 "cloud metadata"
expect blocked   sb1 172.30.200.1 "host (bridge gateway)"
expect blocked   sb1 172.30.200.11 "neighbouring sandbox"
expect blocked   sb2 172.30.200.10 "neighbouring sandbox, reverse"
expect blocked   sb1 172.30.200.250 "sandbox -> preview proxy"
expect reachable proxy 172.30.200.10 "preview proxy -> sandbox (preview path)"
expect reachable proxy 172.30.200.11 "preview proxy -> sandbox 2"
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "SOME FAILED"; exit 1; }
