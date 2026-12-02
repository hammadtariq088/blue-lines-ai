"""Run HTTP assertions against the disposable WordPress fixture."""

from html.parser import HTMLParser
from http.cookiejar import CookieJar
import json
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.parse import urlencode, urlparse
from urllib.request import build_opener, HTTPCookieProcessor, HTTPRedirectHandler


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class FormAndScripts(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.action = ""
        self.forms = {}
        self.scripts = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "form":
            self.action = urlparse(attrs.get("action", "")).path
            self.forms[self.action] = {}
        if tag == "input" and self.action in self.forms and attrs.get("name"):
            self.forms[self.action][attrs["name"]] = attrs.get("value", "")
        if tag == "script" and attrs.get("data-blai-bot"):
            self.scripts.append(attrs)

    def handle_endtag(self, tag):
        if tag == "form":
            self.action = ""


base, fixtures_path = sys.argv[1:]
assert urlparse(base).hostname == "127.0.0.1", "Run only against the disposable loopback WordPress fixture."
fixtures = json.loads(Path(fixtures_path).read_text())
option = "blue_lines_ai_chat"
api = "https://blai-api.example.test"
bot = "55555555-5555-4555-8555-555555555555"
settings = "/wp-admin/options-general.php?page=blue-lines-ai-chat"
post = "/wp-admin/admin-post.php"
test_action = "blue_lines_ai_chat_test_connection"


def call(client, path, data=None):
    body = urlencode(data, doseq=True).encode() if data is not None else None
    try:
        response = client.open(base + path, data=body, timeout=15)
    except HTTPError as error:
        response = error
    with response:
        return response.code, response.read().decode(errors="replace")


def login(username, password):
    client = build_opener(HTTPCookieProcessor(CookieJar()), NoRedirect())
    assert call(client, "/wp-login.php")[0] == 200
    status, _ = call(client, "/wp-login.php", dict(log=username, pwd=password, testcookie=1, redirect_to=base + "/wp-admin/"))
    assert status == 302, "WordPress fixture login failed"
    return client


admin = login("blai_fixture_admin", "blai-local-admin-fixture")
reader = login("blai_fixture_reader", "blai-local-reader-fixture")
guest = build_opener(HTTPCookieProcessor(CookieJar()), NoRedirect())
assert call(reader, settings)[0] == 403
assert call(reader, post, {"action": test_action})[0] == 403
assert call(admin, post + "?action=" + test_action)[0] == 405
assert call(admin, post, {"action": test_action, "_wpnonce": "invalid"})[0] == 403


def form_data():
    status, html = call(admin, settings)
    assert status == 200
    assert "Blue Lines AI Chat" in html
    return FormAndScripts(html).forms


def save(**changes):
    fields = form_data()["/wp-admin/options.php"]
    data = {
        **{key: fields[key] for key in ("option_page", "action", "_wpnonce", "_wp_http_referer")},
        **{f"{option}[{key}]" + ("[]" if isinstance(value, list) else ""): value for key, value in {
            "api": api, "bot": bot, "enabled": "1", "consent": "keep", "woocommerce": "1", **changes
        }.items()},
    }
    assert call(admin, "/wp-admin/options.php", data)[0] == 302


def public_scripts(name):
    paths = {"shop": "/?post_type=product", "product": f"/?post_type=product&p={fixtures.get('product')}"}
    status, html = call(guest, paths.get(name, "/?page_id=" + str(fixtures[name])))
    assert status == 200, (name, status)
    if name == "elementor" and fixtures.get("elementor_active"):
        assert "Fixture Elementor heading" in html
    return FormAndScripts(html).scripts


assert not public_scripts("gutenberg")
assert call(admin, "/wp-admin/options.php", {"option_page": "blue_lines_ai_chat_settings", "action": "update", "_wpnonce": "bad"})[0] == 403
save(api="https://unapproved.example.test", consent="approve")
assert not public_scripts("gutenberg")
save(api="https://127.0.0.1", consent="approve")
assert not public_scripts("gutenberg")
save()
assert not public_scripts("gutenberg")
save(consent="approve", selection="selected", device="mobile", **{
    "include": [fixtures["gutenberg"], fixtures["excluded"]], "exclude": [fixtures["excluded"]],
})
scripts = public_scripts("gutenberg")
assert len(scripts) == 1
script = scripts[0]
assert script["data-blai-bot"] == bot and script["data-blai-device"] == "mobile"
assert script["crossorigin"] == "anonymous" and script["integrity"].startswith("sha256-") and "async" in script
assert script["src"].startswith(api + "/widget/assets/")
assert not public_scripts("excluded")
assert not public_scripts("elementor")

nonce = form_data()["/wp-admin/admin-post.php"]["_wpnonce"]
assert call(admin, post, {"action": test_action, "_wpnonce": nonce})[0] == 303
assert "Connected to the development widget in mock mode." in call(admin, settings)[1]
assert "Connected to the development widget" not in call(guest, "/?page_id=" + str(fixtures["gutenberg"]))[1]

save(selection="all", device="desktop")
assert len(public_scripts("elementor")) == 1
assert not public_scripts("protected")
if "shop" in fixtures:
    assert call(guest, "/?add-to-cart=" + str(fixtures["product"]))[0] in (200, 302)
    for name in ("shop", "product", "cart", "checkout", "myaccount"):
        assert len(public_scripts(name)) == 1, name
    save(woocommerce="0")
    for name in ("shop", "product", "cart", "checkout", "myaccount"):
        assert not public_scripts(name), name
    assert len(public_scripts("gutenberg")) == 1
save(bot="66666666-6666-4666-8666-666666666666")
assert not public_scripts("gutenberg")
save(consent="approve")
save(consent="revoke")
assert not public_scripts("gutenberg")
print("WordPress HTTP checks passed: consent, nonces, roles, HTTPS diagnostics, one script, visibility, and local storefront routes.")
