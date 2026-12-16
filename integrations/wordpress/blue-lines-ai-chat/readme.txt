=== Blue Lines AI Chat ===
Requires at least: 6.3
Requires PHP: 7.4
Stable tag: 0.2.0

Connect a saved Blue Lines AI chatbot to the front end of WordPress.

== Installation ==

1. Ask the site operator to add the approved HTTPS API origin to the BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS array in wp-config.php.
2. Upload this ZIP in Plugins > Add New Plugin > Upload Plugin and activate it.
3. Open Settings > Blue Lines AI Chat. Enter the HTTPS API origin and the public chatbot ID. Add the dashboard management URL if desired.
4. Review the data disclosure, approve the connection and save. Test the saved connection, choose page and device rules, then enable chat.

The widget requires a published chatbot and the exact WordPress origin in the approved runtime allowlist. Production widget and support features require separate operator activation. Test the connection and asset integrity on a disposable WordPress site before rollout.

== External service ==

The widget is loaded from the approved API with a versioned integrity digest. The browser sends the site origin, public chatbot ID, IP address, session data and visitor messages to the API. Live replies may send messages and retrieved business context to OpenAI. When site support is enabled, the API stores visitor messages, human replies and contact details voluntarily submitted through the consent form. The admin connection test checks widget availability and asset integrity without sending chat messages. The plugin stores only local settings and a temporary diagnostic result.

== Removal ==

Deactivation stops the plugin's embed. Uninstall removes local plugin settings and diagnostics. Remote chatbots and stored conversations are managed in Blue Lines AI.
