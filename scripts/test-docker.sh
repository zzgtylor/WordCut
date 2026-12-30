#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
image="wordcut-check-$$"
temp="$(mktemp -d)"
server=""
finish_wordcut_container_checks() {
  if [[ -n "$server" ]]; then
    docker logs "$server" || true
    docker rm -f "$server" > /dev/null || true
  fi
  docker image rm "$image:studio" "$image:cli" > /dev/null 2>&1 || true
  rm -rf -- "$temp"
}
trap finish_wordcut_container_checks EXIT

docker build --target studio --tag "$image:studio" .
server="$(docker run --read-only --tmpfs /tmp --detach -p 127.0.0.1::8080 "$image:studio")"
url="http://$(docker port "$server" 8080/tcp | head -1)"
# Docker can publish the port before nginx is ready to accept requests.
for i in {1..12};do
  health="$(docker inspect --format '{{.State.Health.Status}}' "$server")"
  if [[ "$health" == healthy ]]; then break; fi
  sleep 1
done
test "$health" = healthy
curl --fail --silent --show-error --retry 10 --retry-delay 1 --retry-connrefused "$url/health" | grep -Fx 'ok'
curl -fsSI "$url/" | grep '200 OK'
curl -fsS "$url/" | grep '<title>WordCut'
curl -fsS "$url/manifest.webmanifest" | grep 'WordCut'
curl -fsS "$url/service-worker.js" -o "$temp/service-worker.js"
grep -q 'wordcut-shell:' "$temp/service-worker.js"
curl -fsSI "$url/app-icon-192.png" | grep -i 'image/png'
curl -fsS "$url/listening.html" | grep 'Blind listening'
curl -fsS "$url/feedback.html" | grep 'WordCut · Feedback'
curl -fsS "$url/voice/before.wav" -o "$temp/voice.wav"
cmp "$temp/voice.wav" public/voice/before.wav
curl -fsS "$url/demo-en.mp3" -o "$temp/demo.mp3"
cmp "$temp/demo.mp3" public/demo-en.mp3
# Check the actual versioned pair in the image, without needing Node on the host.
wasm="$(docker exec "$server" sh -c 'cd /srv/wordcut && set -- ort/*/*.wasm && test "$#" = 1 && test -f "$1" && echo "$1"')"
curl -fsSI "$url/$wasm" | grep -i 'application/wasm'
curl -fsSI "$url/${wasm%.wasm}.mjs" | grep -Ei '(java|ecma)script'
curl -fsS -r 0-31 "$url/examples/before.mp4" > "$temp/range"
test "$(wc -c < "$temp/range")" -eq 32
curl -fsS "$url/models/5332fcc3/Xenova/whisper-tiny/config.json" | grep '"whisper"'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$url/no-such-file")" = 404
# The build writes the policy into the page. Every answer carries the same one as a header.
policy="$(curl -fsS "$url/" | sed -n 's/.*http-equiv="Content-Security-Policy" content="\([^"]*\)".*/\1/p' | sed "s/&#39;/'/g")"
test -n "$policy"
worker="$(docker exec "$server" sh -c 'cd /srv/wordcut && echo assets/localAsr.worker-*.js')"
for path in "" index.html voice/ examples/ demo-en.mp3 "$worker" "${wasm%.wasm}.mjs"; do
  curl -fsSI -o /dev/null "$url/$path"
done
for path in "" index.html voice/ examples/ demo-en.mp3 no-such-file "$worker" "${wasm%.wasm}.mjs"; do
  headers="$(curl -sSI "$url/$path" | tr -d '\r')"
  grep -iFx 'x-content-type-options: nosniff' <<< "$headers"
  grep -iFx "content-security-policy: $policy; frame-ancestors 'self'" <<< "$headers"
  if grep -Ei '^server: nginx/' <<< "$headers"; then exit 1; fi
done
curl -fsSI "$url/" | grep -i '^cache-control: no-cache'
# The redirect must keep the port that the user chose.
curl -fsSI "$url/voice" | tr -d '\r' | grep -iFx 'location: /voice/'
for path in /.env /.git/config '/../../etc/passwd' '/%2e%2e/%2e%2e/etc/passwd' '/..%2f..%2fetc/passwd'; do
  code="$(curl -sS --path-as-is -o /dev/null -w '%{http_code}' "$url$path")"
  [[ "$code" == 400 || "$code" == 404 ]]
done
for method in PUT DELETE POST TRACE; do
  test "$(curl -sS -X "$method" -o /dev/null -w '%{http_code}' "$url/index.html")" = 405
done
if docker logs "$server" 2>&1 | grep -E '\[(error|crit|emerg|alert)\]'; then exit 1; fi

docker build --target cli --tag "$image:cli" .
run_wordcut_container() {
  docker run --rm --network none --read-only --tmpfs /tmp --user "$(id -u):$(id -g)" -i \
    -v "$temp:/work" "$image:cli" "$@"
}
run_wordcut_container validate - < examples/two-takes.json | grep '"duration": 3'
cp src/demo-en.json "$temp/words.json"
run_wordcut_container init words.json --media demo.mp3 --out job.json
run_wordcut_container render job.json --media demo.mp3 --out export.wav
test -s "$temp/export.wav"
echo 'Both WordCut Docker targets passed.'
