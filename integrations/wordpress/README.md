# Blue Lines AI Chat

Blue Lines Tech · Version 0.3.0 · Text domain `blue-lines-ai-chat`

[Installable plugin ZIP](blue-lines-ai-chat.zip) for WordPress 6.3+ and PHP 7.4+. It loads the existing Blue Lines AI widget from the approved API. Chatbot content, published branding, white-label settings, retrieval, and quotas are managed in the Blue Lines AI dashboard.

Production configuration and coordinated rollback are covered in the [Phase 8 release runbook](../../docs/phase-8-conversations-crm-analytics.md#release-ordering-and-rollback).

## Install on a disposable WordPress site

1. Prepare the loopback development API using the [widget development instructions](../../docs/widget.md). Apply repository migrations to the disposable Supabase database, including `202612010007_widget_connection_status.sql`. Publish a test chatbot with the WordPress site's hostname in its allowed domains. Add the exact WordPress home origin to `WIDGET_DEV_ORIGINS`. Keep `WIDGET_DEV_LIVE=false` for mock tests.
2. The site operator adds the approved, reachable HTTPS API origin to `wp-config.php`, before WordPress loads. Use an approved private development ingress subject to the existing API restrictions. It must present a trusted TLS certificate and be reachable under WordPress's safe HTTP policy. The API URL is an origin with no path or query and uses port 443.

   ```php
   define( 'BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS', array( 'https://dev-chat.example.com' ) );
   ```

3. In WordPress, open **Plugins → Add New Plugin → Upload Plugin**, select `blue-lines-ai-chat.zip`, and activate it. Open **Settings → Blue Lines AI Chat**.
4. Enter the approved API origin and the **public** chatbot ID shown under Deployment in Blue Lines AI. The optional HTTPS dashboard URL opens the management dashboard. Read the data disclosure, choose **Approve the connection shown in this form**, and save.
5. Select **Test connection**. Success confirms that the backend permits the site origin and published bot, returns the pinned widget version, and serves the expected JavaScript bytes with the correct CORS header. The test does not start a visitor session or reserve tokens.
6. Enable chat, save the page rules, and reload a public page. Purge page and CDN caches after changing visibility, disabling chat, or removing the plugin.

The operator allowlist is independent of the editable settings. The Settings API checks administrator capabilities and nonces, and the connection probe requires a separate nonce-protected POST. The plugin stores local options and a short-lived diagnostic status. The browser receives the public chatbot ID, device preference, and pinned HTTPS asset URL and digest. It obtains the published appearance from the existing widget API. Review or update the site privacy notice before enabling chat.

## Visibility and removal

- **Selected pages only** accepts WordPress pages, including pages edited in Gutenberg or Elementor. An exclusion always wins when both lists contain a page. Standard themes must call the normal WordPress frontend enqueue and footer hooks.
- **Desktop only** displays the widget from 768 CSS pixels wide. **Mobile only** displays it below that width. Media queries apply after delivery and work with shared page caches.
- The WooCommerce checkbox covers store, product, cart, checkout, and account views. The Shop archive is matched to its configured Shop page ID. **All eligible pages** can also show the widget on single products and product archives. The plugin does not read order, customer, or cart records.
- WordPress emits a single plugin script handle. The widget itself deduplicates by API origin and public chatbot ID, including when a manual snippet for the same chatbot is still present. Remove the redundant snippet to avoid loading the asset twice.
- Deactivate to stop the plugin embed and keep local preferences. Uninstall removes plugin-local options and the probe status. Remote chatbots and conversations are managed through Blue Lines AI.

## Reproducible package

From the repository root with the locked npm dependencies and Python 3 installed:

```bash
npm run package:wordpress
unzip -t integrations/wordpress/blue-lines-ai-chat.zip
```

The command builds the existing widget, checks its digest and version against the PHP release contract, and creates the ZIP with fixed file order, timestamps and permissions. The ZIP contains four plugin files. Updating widget bytes requires a new widget asset version and a matching `widget-release.php`.

## Disposable runtime checks

The HTTP fixture can run against WordPress with MariaDB or with the official SQLite Database Integration drop-in. Start from a fresh disposable installation. Place the plugin ZIP contents in `wp-content/plugins`, and copy `tests/http-fixture.php` into `wp-content/mu-plugins`. Configure the disposable WordPress home and site URLs as `http://127.0.0.1:8887`. In its `wp-config.php` add:

```php
define('BLAI_DISPOSABLE_WORDPRESS', true);
define( 'BLAI_DISPOSABLE_WIDGET_FILE', '/absolute/repo/apps/widget/dist/widget.js' );
define( 'BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS', array( 'https://blai-api.example.test' ) );
```

```bash
php integrations/wordpress/tests/bootstrap.php "$WP_FIXTURE" install
php integrations/wordpress/tests/bootstrap.php "$WP_FIXTURE" seed > /tmp/blai-wp-pages.json
php -S 127.0.0.1:8887 -t "$WP_FIXTURE"
```

In another terminal run the HTTP checks, stop the server, then run lifecycle cleanup:

```bash
python3 integrations/wordpress/tests/smoke.py http://127.0.0.1:8887 /tmp/blai-wp-pages.json
php integrations/wordpress/tests/bootstrap.php "$WP_FIXTURE" remove
```

The fixture exercises WordPress roles, nonces, options, public enqueue and the safe HTTP call contract with local responses. It blocks outbound requests. To exercise WooCommerce and Elementor, extract their plugin ZIPs into the fixture's plugin directory before `install`. [WordPress safe HTTP API](https://developer.wordpress.org/reference/functions/wp_safe_remote_post/) · [SQLite integration](https://wordpress.org/plugins/sqlite-database-integration/)

For manual browser acceptance, save and approve the connection against the private mock API. Open a published Gutenberg page and a published Elementor page. Verify one launcher and open it to check branding. Reload with a matching manual embed present and inspect that only one launcher mounts. Check selected and excluded pages, including a page on both lists. Narrow the viewport below 768 pixels and verify each device setting. Check the Shop, a single product, cart, checkout and account with the WooCommerce flag on and off. In DevTools, verify that the asset loads with the pinned digest and that a mock conversation opens. Send an English, Urdu and Roman Urdu greeting. Deactivate and reload an uncached page to confirm the launcher disappears. Uninstall and verify that the dashboard still contains the published chatbot.

## WooCommerce shopping

Version 0.3.0 includes the 0.8.0 widget contract. With WooCommerce active, enable **Shopping actions** in the plugin after the dashboard connection, chatbot assignment, and relevant server flags are approved. Cart actions use the store’s existing same-origin WooCommerce session and Store API nonce. Shoppers use the store’s cart, checkout and account pages. Keep authenticated WordPress pages and Store API cart responses out of shared caches. If WooCommerce is inactive or the widget is installed without this plugin, the product links still work.

See the [Phase 9 activation and rollback procedure](../../docs/phase-9-woocommerce-integration.md).
