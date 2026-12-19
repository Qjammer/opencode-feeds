#!/bin/sh
set -eu

work=$(mktemp -d)
container=
cleanup() {
  if [ -n "$container" ]; then docker rm -f "$container" >/dev/null; fi
  rm -rf -- "$work"
}
trap cleanup EXIT

# Trust this certificate only in the test processes. GreenMail runs as a different UID;
# the keystore is readable in the container but its parent directory is private on the host.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$work/key.pem" -out "$work/cert.pem" 2>"$work/openssl.log" || {
  cat "$work/openssl.log" >&2
  exit 1
}
openssl pkcs12 -export -in "$work/cert.pem" -inkey "$work/key.pem" -out "$work/greenmail.p12" -passout pass:fixture-keystore
chmod 644 "$work/greenmail.p12"

container=$(docker run -d -p 127.0.0.1::3025 -p 127.0.0.1::3993 \
  -v "$work/greenmail.p12:/home/greenmail/fixture.p12:ro" \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imaps -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=fixture:fixture-password@example.test -Dgreenmail.tls.keystore.file=/home/greenmail/fixture.p12 -Dgreenmail.tls.keystore.password=fixture-keystore' \
  greenmail/standalone:2.1.18)
smtp_port=$(docker port "$container" 3025/tcp | cut -d: -f2)
imap_port=$(docker port "$container" 3993/tcp | cut -d: -f2)

archive=$(npm pack --silent --pack-destination "$work")
tar -xzf "$work/$archive" -C "$work"
if ! NODE_EXTRA_CA_CERTS="$work/cert.pem" node tests/imap.ts "$work/package/index.ts" "$smtp_port" "$imap_port"; then
  docker logs "$container" >&2
  exit 1
fi
