#!/bin/sh
# Runs the image the way people do: no extra rights, a stop, an update and a folder it may not write to.
set -eu
image="$1"
folder=$(mktemp -d)
sed "s#image: .*#image: $image#" compose.yaml > "$folder/compose.yaml"
compose() { docker compose --project-directory "$folder" -f "$folder/compose.yaml" "$@"; }
trap 'compose down -v >/dev/null 2>&1 || true' EXIT
url=http://127.0.0.1:4528
call() { curl -sf -H 'Content-Type: application/json' "$@"; }
wait_for() {
  for _ in $(seq 1 60); do curl -sf "$url/healthz" >/dev/null && return 0; sleep 0.5; done
  compose logs; return 1
}

echo '- it starts as an ordinary user'
compose up -d
wait_for
test "$(compose exec -T lattitude id -u)" != 0
curl -sf "$url/" | grep -q Lattitude

echo '- every kind of check works without extra rights'
for check in '{"kind":"ping","address":"127.0.0.1"}' '{"kind":"ping","address":"localhost"}' '{"kind":"tcp","address":"127.0.0.1:4528"}' '{"kind":"web","address":"http://127.0.0.1:4528/healthz"}'; do
  answer=$(call -d "$check" "$url/api/test")
  echo "  $check $answer"
  echo "$answer" | grep -q '"rtt":[0-9]'
done
answer=$(call -d '{"kind":"ping","address":"no-such-name.invalid"}' "$url/api/test")
echo "  a name that does not exist: $answer"
echo "$answer" | grep -q 'Name not found'

echo '- replies are stored, and survive a new container'
call -d '{"kind":"ping","address":"127.0.0.1","name":"Myself","interval":1}' "$url/api/targets" >/dev/null
sleep 6
before=$(date +%s)
compose stop
test $(($(date +%s) - before)) -lt 6
compose up -d --force-recreate
wait_for
call "$url/api/series?target=4&from=$((($(date +%s) - 600) * 1000))" | grep -q '"n":[1-9]'
call "$url/api/state" | grep -q Myself

echo '- a folder it may not write to gives a clear message'
mkdir -m 755 "$folder/locked"
docker run --rm --user 12345 -v "$folder/locked:/data" "$image" > "$folder/out.txt" 2>&1 && exit 1
grep -q 'cannot write to its data folder' "$folder/out.txt"
echo 'All good.'
