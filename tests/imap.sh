#!/bin/sh
set -eu

work=$(mktemp -d)
container=
cleanup() {
  if [ -n "$container" ]; then docker rm -f "$container" >/dev/null; fi
  rm -rf -- "$work"
}
trap cleanup EXIT

# Trust this certificate only in the test processes. Dovecot runs as a different UID;
# the fixture key is readable in the container but its directory is private on the host.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$work/tls.key" -out "$work/tls.crt" 2>"$work/openssl.log" || {
  cat "$work/openssl.log" >&2
  exit 1
}
chmod 644 "$work/tls.crt" "$work/tls.key"

container=$(docker run -d -p 127.0.0.1::31993 \
  -v "$work/tls.crt:/etc/dovecot/ssl/tls.crt:ro" \
  -v "$work/tls.key:/etc/dovecot/ssl/tls.key:ro" \
  -e USER_PASSWORD=fixture-password \
  dovecot/dovecot:2.4.2)
imap_port=$(docker port "$container" 31993/tcp | cut -d: -f2)

archive=$(npm pack --silent --pack-destination "$work")
tar -xzf "$work/$archive" -C "$work"
if ! NODE_EXTRA_CA_CERTS="$work/tls.crt" node tests/imap.ts "$work/package/index.ts" "$imap_port"; then
  docker logs "$container" >&2
  exit 1
fi
