#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <base-url>" >&2
  exit 2
fi

BASE_URL="${1%/}"
TEST_POST_SLUG="${TEST_POST_SLUG:-cambridge-theo-khoi-lop-hay-nang-luc}"
TEST_DRAFT_SLUG="${TEST_DRAFT_SLUG:-bai-nhap-chua-dang}"
TEST_GONE_SLUG="${TEST_GONE_SLUG:-bai-da-xoa}"
CANONICAL_ORIGIN="${CANONICAL_ORIGIN:-https://thienuy.edu.vn}"
TEST_MEDIA_PATH="${TEST_MEDIA_PATH:-}"
TEST_ASSET_PATH="${TEST_ASSET_PATH:-}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

failures=0

fail() {
  echo "FAIL: $1" >&2
  failures=$((failures + 1))
}

pass() {
  echo "PASS: $1"
}

fetch() {
  local path="$1"
  local name="$2"
  local hdr="$TMP_DIR/${name}.hdr"
  local body="$TMP_DIR/${name}.body"
  local code
  code="$(curl -sS -D "$hdr" -o "$body" -w '%{http_code}' "${BASE_URL}${path}")"
  echo "$code"
}

assert_status() {
  local path="$1"
  local expected="$2"
  local name="$3"
  local actual
  actual="$(fetch "$path" "$name")"
  if [ "$actual" != "$expected" ]; then
    fail "$path expected HTTP $expected, got $actual"
  else
    pass "$path -> HTTP $actual"
  fi
}

assert_header_matches() {
  local name="$1"
  local regex="$2"
  local desc="$3"
  local hdr="$TMP_DIR/${name}.hdr"
  if grep -Eqi "$regex" "$hdr"; then
    pass "$desc"
  else
    fail "$desc (missing header matching: $regex)"
  fi
}

assert_body_contains() {
  local name="$1"
  local needle="$2"
  local desc="$3"
  local body="$TMP_DIR/${name}.body"
  if grep -Fq "$needle" "$body"; then
    pass "$desc"
  else
    fail "$desc (missing: $needle)"
  fi
}

# 1. Homepage / and /index.html include SSI latest-posts block + HSTS + link to test post
assert_status "/" "200" "home_root"
assert_header_matches "home_root" '^strict-transport-security:' "/ has HSTS"
assert_body_contains "home_root" 'id="latest-news"' "/ has #latest-news section"
assert_body_contains "home_root" "/tin-tuc/${TEST_POST_SLUG}/" "/ latest-posts links to /tin-tuc/${TEST_POST_SLUG}/"

assert_status "/index.html" "200" "home_index"
assert_header_matches "home_index" '^strict-transport-security:' "/index.html has HSTS"
assert_body_contains "home_index" 'id="latest-news"' "/index.html has #latest-news section"
assert_body_contains "home_index" "/tin-tuc/${TEST_POST_SLUG}/" "/index.html latest-posts links to /tin-tuc/${TEST_POST_SLUG}/"

# 2. Published post -> 200 + CSP + HSTS + OG tags + absolute canonical
assert_status "/tin-tuc/${TEST_POST_SLUG}/" "200" "post_ok"
assert_header_matches "post_ok" '^content-security-policy:.*default-src .self.' "post has CSP"
assert_header_matches "post_ok" '^strict-transport-security:' "post has HSTS"
assert_body_contains "post_ok" "<link rel=\"canonical\" href=\"${CANONICAL_ORIGIN}/tin-tuc/${TEST_POST_SLUG}/\"" "post has absolute canonical"
assert_body_contains "post_ok" 'property="og:title"' "post has og:title"
assert_body_contains "post_ok" 'property="og:image"' "post has og:image"
assert_body_contains "post_ok" "property=\"og:url\" content=\"${CANONICAL_ORIGIN}/tin-tuc/${TEST_POST_SLUG}/\"" "post has og:url"

# 3. Draft/unpublished -> 404; deleted -> 410
assert_status "/tin-tuc/${TEST_DRAFT_SLUG}/" "404" "post_draft_404"
assert_status "/tin-tuc/${TEST_GONE_SLUG}/" "410" "post_gone_410"

# 4. Missing trailing slash -> 301 to trailing slash
assert_status "/tin-tuc/${TEST_POST_SLUG}" "301" "post_noslash_301"
assert_header_matches "post_noslash_301" "^location:.*\/tin-tuc\/${TEST_POST_SLUG}\/" "301 Location ends with /tin-tuc/${TEST_POST_SLUG}/"

# 5. Invalid slug regex -> 404
assert_status "/tin-tuc/Bad_Slug/" "404" "bad_slug_404"

# 6. Media & assets boundaries
assert_status "/media/x.svg" "404" "media_svg_404"
if [ -n "$TEST_MEDIA_PATH" ]; then
  assert_status "$TEST_MEDIA_PATH" "200" "media_valid_200"
  assert_header_matches "media_valid_200" '^cache-control:.*max-age=604800' "valid media has 7d cache"
  assert_header_matches "media_valid_200" '^strict-transport-security:' "valid media preserves HSTS"
fi

assert_status "/_assets/.refs.json" "404" "assets_refs_404"
if [ -n "$TEST_ASSET_PATH" ]; then
  assert_status "$TEST_ASSET_PATH" "200" "asset_valid_200"
  assert_header_matches "asset_valid_200" '^cache-control:.*immutable' "valid asset has immutable cache"
  assert_header_matches "asset_valid_200" '^strict-transport-security:' "valid asset preserves HSTS"
fi

# 7. Internal/private locations blocked externally
assert_status "/_templates/post.html" "404" "templates_404"
assert_status "/_fragments/latest-posts.html" "404" "fragments_404"

# 8. sitemap-posts.xml lists test post
assert_status "/sitemap-posts.xml" "200" "sitemap_posts"
assert_body_contains "sitemap_posts" "${CANONICAL_ORIGIN}/tin-tuc/${TEST_POST_SLUG}/" "sitemap-posts.xml lists test post"

if [ "$failures" -gt 0 ]; then
  echo "news-vhost.sh: $failures check(s) failed" >&2
  exit 1
fi

echo "news-vhost.sh: all checks passed"
