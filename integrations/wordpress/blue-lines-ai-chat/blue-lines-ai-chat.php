<?php
/**
 * Plugin Name: Blue Lines AI Chat
 * Description: Connects an approved Blue Lines AI chatbot to the front end of your WordPress site.
 * Version: 0.4.0
 * Author: Blue Lines Tech
 * Text Domain: blue-lines-ai-chat
 * Requires at least: 6.3
 * Requires PHP: 7.4
 * Update URI: false
 */

namespace BlueLinesAI\Chat;

defined( 'ABSPATH' ) || exit;
require_once __DIR__ . '/widget-release.php';

final class Plugin {
	const VERSION = '0.4.0';
	const OPTION = 'blue_lines_ai_chat';
	const GROUP = 'blue_lines_ai_chat_settings';
	const SLUG = 'blue-lines-ai-chat';
	const SCRIPT = 'blue-lines-ai-chat-widget';
	const TEST = 'blue_lines_ai_chat_test_connection';
	const STATUS = 'blue_lines_ai_chat_connection';

	private static $embed = array();

	public static function register() {
		register_activation_hook( __FILE__, array( self::class, 'activate' ) );
		register_deactivation_hook( __FILE__, array( self::class, 'deactivate' ) );
		add_action( 'init', function () {
			load_plugin_textdomain( self::SLUG, false, dirname( plugin_basename( __FILE__ ) ) . '/languages' );
		} );
		add_action( 'admin_menu', array( self::class, 'admin_menu' ) );
		add_action( 'admin_init', array( self::class, 'register_settings' ) );
		add_action( 'admin_post_' . self::TEST, array( self::class, 'test_connection' ) );
		add_action( 'wp_enqueue_scripts', array( self::class, 'enqueue' ) );
		add_filter( 'wp_script_attributes', array( self::class, 'script_attributes' ) );
	}

	private static function defaults() {
		return array(
			'enabled' => false, 'api' => '', 'bot' => '', 'dashboard' => '', 'approval' => '',
			'selection' => 'all', 'include' => array(), 'exclude' => array(), 'device' => 'all', 'woocommerce' => true, 'shopping' => false,
		);
	}

	public static function activate() {
		add_option( self::OPTION, self::defaults(), '', false );
	}

	public static function deactivate() {
		delete_transient( self::STATUS );
	}

	private static function settings() {
		$saved = get_option( self::OPTION );
		return array_replace( self::defaults(), is_array( $saved ) ? $saved : array() );
	}

	private static function api_origin( $value ) {
		if ( ! is_string( $value ) || strlen( $value ) > 265 ) {
			return '';
		}
		$label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
		$host = '(?:' . $label . '\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])';
		if ( ! preg_match( '~\Ahttps://(' . $host . ')(?::443)?/?\z~i', trim( $value ), $match ) || strlen( $match[1] ) > 253 ) {
			return '';
		}
		return 'https://' . strtolower( $match[1] );
	}

	private static function approved_api( $value ) {
		$origin = self::api_origin( $value );
		$policy = defined( 'BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS' ) ? BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS : array();
		if ( '' !== $origin && is_array( $policy ) ) {
			foreach ( $policy as $allowed ) {
				if ( $origin === self::api_origin( $allowed ) ) {
					return $origin;
				}
			}
		}
		return '';
	}

	private static function public_id( $value ) {
		return is_string( $value ) && preg_match( '/\A[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z/i', trim( $value ) )
			? strtolower( trim( $value ) ) : '';
	}

	private static function site_origin() {
		$url = wp_parse_url( home_url( '/' ) );
		if ( empty( $url['host'] ) || ! in_array( $url['scheme'] ?? '', array( 'https', 'http' ), true ) ) {
			return '';
		}
		$port = $url['port'] ?? ( 'https' === $url['scheme'] ? 443 : 80 );
		$default_port = 'https' === $url['scheme'] ? 443 : 80;
		return $url['scheme'] . '://' . strtolower( $url['host'] ) . ( $port === $default_port ? '' : ':' . $port );
	}

	private static function scope_key( $api, $bot ) {
		$site = self::site_origin();
		return $api && $bot && $site ? hash( 'sha256', $api . "\n" . $bot . "\n" . $site ) : '';
	}

	private static function connection( $settings ) {
		$api = self::approved_api( $settings['api'] );
		$bot = self::public_id( $settings['bot'] );
		$key = self::scope_key( $api, $bot );
		return $key ? array( 'api' => $api, 'bot' => $bot, 'key' => $key ) : array();
	}

	private static function dashboard_url( $value ) {
		if ( ! is_string( $value ) || strlen( $value ) > 2048 ) {
			return '';
		}
		$url = wp_parse_url( trim( $value ) );
		if ( empty( $url['host'] ) || 'https' !== ( $url['scheme'] ?? '' ) || isset( $url['user'] ) || isset( $url['pass'] ) ) {
			return '';
		}
		return esc_url_raw( trim( $value ), array( 'https' ) );
	}

	private static function page_ids( $input ) {
		$ids = array();
		foreach ( array_slice( is_array( $input ) ? $input : array(), 0, 200 ) as $value ) {
			if ( ( is_int( $value ) || is_string( $value ) ) && preg_match( '/\A[1-9][0-9]{0,9}\z/', (string) $value ) ) {
				$id = (int) $value;
				if ( 'page' === get_post_type( $id ) ) {
					$ids[] = $id;
				}
			}
		}
		return array_values( array_unique( $ids ) );
	}

	public static function register_settings() {
		register_setting( self::GROUP, self::OPTION, array(
			'type' => 'array', 'default' => self::defaults(), 'show_in_rest' => false,
			'sanitize_callback' => array( self::class, 'sanitize' ),
		) );
	}

	public static function sanitize( $input ) {
		$input = is_array( $input ) ? $input : array();
		$settings = self::defaults();
		$settings['api'] = self::api_origin( $input['api'] ?? '' );
		$settings['bot'] = self::public_id( $input['bot'] ?? '' );
		$settings['dashboard'] = self::dashboard_url( $input['dashboard'] ?? '' );
		$settings['selection'] = ( $input['selection'] ?? '' ) === 'selected' ? 'selected' : 'all';
		$settings['device'] = in_array( $input['device'] ?? '', array( 'desktop', 'mobile' ), true ) ? $input['device'] : 'all';
		$settings['include'] = self::page_ids( $input['include'] ?? array() );
		$settings['exclude'] = self::page_ids( $input['exclude'] ?? array() );
		$settings['shopping'] = ( $input['shopping'] ?? '' ) === '1';
		$settings['woocommerce'] = ( $input['woocommerce'] ?? '' ) === '1';
		$connection = self::connection( $settings );
		$previous = self::settings();
		$consent = $input['consent'] ?? '';
		if ( $connection && ( 'approve' === $consent || ( 'keep' === $consent && $previous['approval'] === $connection['key'] ) ) ) {
			$settings['approval'] = $connection['key'];
		}
		if ( ! empty( $input['api'] ) && ! self::approved_api( $settings['api'] ) ) {
			add_settings_error( self::OPTION, 'api', __( 'Enter an HTTPS API origin approved in the site configuration.', 'blue-lines-ai-chat' ) );
		}
		if ( ! empty( $input['bot'] ) && ! $settings['bot'] ) {
			add_settings_error( self::OPTION, 'bot', __( 'Enter the public chatbot UUID from the Blue Lines AI dashboard.', 'blue-lines-ai-chat' ) );
		}
		if ( ! empty( $input['dashboard'] ) && ! $settings['dashboard'] ) {
			add_settings_error( self::OPTION, 'dashboard', __( 'Enter a valid HTTPS dashboard link.', 'blue-lines-ai-chat' ) );
		}
		if ( ( $input['enabled'] ?? '' ) === '1' ) {
			$settings['enabled'] = '' !== $settings['approval'];
			if ( ! $settings['enabled'] ) {
				add_settings_error( self::OPTION, 'consent', __( 'Approve the configured connection before enabling chat.', 'blue-lines-ai-chat' ) );
			}
		}
		return $settings;
	}

	private static function commerce_page() {
		return ( function_exists( 'is_woocommerce' ) && is_woocommerce() )
			|| ( function_exists( 'is_cart' ) && is_cart() )
			|| ( function_exists( 'is_checkout' ) && is_checkout() )
			|| ( function_exists( 'is_account_page' ) && is_account_page() );
	}

	public static function enqueue() {
		if ( is_admin() || is_feed() || is_embed() || is_preview() || is_customize_preview() || is_404()
			|| ( is_singular() && post_password_required() ) ) {
			return;
		}
		$settings = self::settings();
		if ( true !== $settings['enabled'] || ( true !== $settings['woocommerce'] && self::commerce_page() ) ) {
			return;
		}
		$connection = self::connection( $settings );
		if ( ! $connection || $connection['key'] !== $settings['approval'] ) {
			return;
		}
		$page = is_page() ? (int) get_queried_object_id() : 0;
		if ( function_exists( 'is_shop' ) && is_shop() && function_exists( 'wc_get_page_id' ) ) {
			$page = (int) wc_get_page_id( 'shop' );
		}
		if ( in_array( $page, (array) $settings['exclude'], true )
			|| ( 'selected' === $settings['selection'] && ! in_array( $page, (array) $settings['include'], true ) ) ) {
			return;
		}
		self::$embed = array(
			'src' => $connection['api'] . Widget_Release::ASSET_PATH, 'bot' => $connection['bot'], 'device' => $settings['device'],
		);
		if ( true === $settings['shopping'] && function_exists( 'wc_get_cart_url' ) ) {
			self::$embed['shopping'] = array(
				'data-blai-cart-api' => rest_url( 'wc/store/v1/cart' ),
				'data-blai-cart-add' => rest_url( 'wc/store/v1/cart/add-item' ),
				'data-blai-cart' => wc_get_cart_url(),
				'data-blai-checkout' => wc_get_checkout_url(),
				'data-blai-orders' => wc_get_account_endpoint_url( 'orders' ),
			);
			if ( is_user_logged_in() ) {
				self::$embed['shopping']['data-blai-wp-nonce'] = wp_create_nonce( 'wp_rest' );
			}
		}
		wp_enqueue_script( self::SCRIPT, self::$embed['src'], array(), null, array( 'strategy' => 'async', 'in_footer' => true ) );
	}

	public static function script_attributes( $attributes ) {
		if ( self::$embed && ( $attributes['id'] ?? '' ) === self::SCRIPT . '-js'
			&& ( $attributes['src'] ?? '' ) === self::$embed['src'] ) {
			$attributes['data-blai-bot'] = self::$embed['bot'];
			$attributes['integrity'] = Widget_Release::INTEGRITY;
			foreach ( self::$embed['shopping'] ?? array() as $name => $value ) {
				$attributes[ $name ] = $value;
			}
			$attributes['crossorigin'] = 'anonymous';
			if ( in_array( self::$embed['device'], array( 'desktop', 'mobile' ), true ) ) {
				$attributes['data-blai-device'] = self::$embed['device'];
			}
		}
		return $attributes;
	}

	public static function admin_menu() {
		add_options_page( __( 'Blue Lines AI Chat', 'blue-lines-ai-chat' ), __( 'Blue Lines AI Chat', 'blue-lines-ai-chat' ),
			'manage_options', self::SLUG, array( self::class, 'admin_page' ) );
	}

	private static function status_message( $status ) {
		switch ( $status ) {
			case 'mock':
				return __( 'Connected to the development widget in mock mode.', 'blue-lines-ai-chat' );
			case 'production':
				return __( 'Connected to the production widget.', 'blue-lines-ai-chat' );
			case 'development_live':
				return __( 'Connected to the development widget in live test mode.', 'blue-lines-ai-chat' );
			case 'live':
				return __( 'Connected to a live widget. The API did not report its runtime mode.', 'blue-lines-ai-chat' );
			case 'origin':
				return __( 'The API rejected this website origin. Verify the exact origin allowlist.', 'blue-lines-ai-chat' );
			case 'unavailable':
				return __( 'The published widget or connection endpoint is unavailable. Check the public ID, published domains, and runtime feature gate.', 'blue-lines-ai-chat' );
			case 'version':
				return __( 'The API returned an unexpected widget contract or CORS header.', 'blue-lines-ai-chat' );
			case 'asset':
				return __( 'The widget script could not be verified. Check its availability, CORS header, and versioned build digest.', 'blue-lines-ai-chat' );
			case 'limited':
				return __( 'The API limited connection requests. Try again shortly.', 'blue-lines-ai-chat' );
			case 'network':
				return __( 'The HTTPS connection did not complete. Check DNS, certificates, and server egress.', 'blue-lines-ai-chat' );
			default:
				return __( 'Run a connection test for the saved configuration.', 'blue-lines-ai-chat' );
		}
	}

	private static function probe( $connection ) {
		$origin = self::site_origin();
		$args = array(
			'timeout' => 5, 'redirection' => 0, 'sslverify' => true, 'limit_response_size' => 65536,
			'user-agent' => 'Blue Lines AI Chat/' . self::VERSION, 'headers' => array( 'Origin' => $origin ),
		);
		$probe = $args;
		$probe['limit_response_size'] = 1024;
		$probe['headers']['Content-Type'] = 'application/json';
		$probe['body'] = wp_json_encode( array( 'botId' => $connection['bot'], 'widgetVersion' => Widget_Release::VERSION ) );
		$response = wp_safe_remote_post( $connection['api'] . '/widget/v1/connection', $probe );
		if ( is_wp_error( $response ) ) {
			return 'network';
		}
		$code = (int) wp_remote_retrieve_response_code( $response );
		if ( 403 === $code ) {
			return 'origin';
		}
		if ( 429 === $code ) {
			return 'limited';
		}
		if ( 200 !== $code ) {
			return 'unavailable';
		}
		$result = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( ! is_array( $result ) || ( $result['publicId'] ?? '' ) !== $connection['bot']
			|| ( $result['widgetVersion'] ?? '' ) !== Widget_Release::VERSION
			|| ! is_bool( $result['mock'] ?? null )
			|| $origin !== wp_remote_retrieve_header( $response, 'access-control-allow-origin' ) ) {
			return 'version';
		}
		$asset = wp_safe_remote_get( $connection['api'] . Widget_Release::ASSET_PATH, $args );
		if ( is_wp_error( $asset ) || 200 !== (int) wp_remote_retrieve_response_code( $asset )
			|| $origin !== wp_remote_retrieve_header( $asset, 'access-control-allow-origin' )
			|| ! preg_match( '~\A(?:text|application)/javascript(?:;|\z)~i', (string) wp_remote_retrieve_header( $asset, 'content-type' ) )
			|| ! hash_equals( Widget_Release::INTEGRITY, 'sha256-' . base64_encode( hash( 'sha256', wp_remote_retrieve_body( $asset ), true ) ) ) ) {
			return 'asset';
		}
		if ( $result['mock'] ) {
			return 'mock';
		}
		$runtime = $result['runtime'] ?? '';
		if ( 'production' === $runtime ) {
			return 'production';
		}
		return 'development' === $runtime ? 'development_live' : 'live';
	}

	private static function require_admin() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'You cannot manage Blue Lines AI Chat settings.', 'blue-lines-ai-chat' ), '', array( 'response' => 403 ) );
		}
	}

	public static function test_connection() {
		self::require_admin();
		if ( ( $_SERVER['REQUEST_METHOD'] ?? '' ) !== 'POST' ) {
			wp_die( esc_html__( 'Send a POST request to test the connection.', 'blue-lines-ai-chat' ), '', array( 'response' => 405 ) );
		}
		check_admin_referer( self::TEST );
		$settings = self::settings();
		$connection = self::connection( $settings );
		if ( ! $connection || $settings['approval'] !== $connection['key'] ) {
			wp_die( esc_html__( 'Save and approve the connection before testing it.', 'blue-lines-ai-chat' ), '', array( 'response' => 400 ) );
		}
		$last = get_transient( self::STATUS );
		if ( ! is_array( $last ) || ( $last['key'] ?? '' ) !== $connection['key'] || time() - (int) ( $last['at'] ?? 0 ) >= 10 ) {
			set_transient( self::STATUS, array(
				'key' => $connection['key'], 'at' => time(), 'status' => self::probe( $connection ),
			), HOUR_IN_SECONDS );
		}
		wp_safe_redirect( admin_url( 'options-general.php?page=' . self::SLUG ), 303 );
		exit;
	}

	private static function page_select( $key, $selected, $pages, $label ) {
		?>
		<tr>
			<th scope="row"><label for="<?php echo esc_attr( self::OPTION . '_' . $key ); ?>"><?php echo esc_html( $label ); ?></label></th>
			<td><select id="<?php echo esc_attr( self::OPTION . '_' . $key ); ?>" name="<?php echo esc_attr( self::OPTION . '[' . $key . '][]' ); ?>" multiple size="6">
				<?php foreach ( $pages as $page ) : ?>
					<option value="<?php echo esc_attr( (string) $page->ID ); ?>" <?php selected( in_array( $page->ID, (array) $selected, true ) ); ?>>
						<?php echo esc_html( $page->post_title ? $page->post_title : __( '(Untitled page)', 'blue-lines-ai-chat' ) ); ?>
					</option>
				<?php endforeach; ?>
			</select></td>
		</tr>
		<?php
	}

	public static function admin_page() {
		self::require_admin();
		$settings = self::settings();
		$connection = self::connection( $settings );
		$approved = $connection && $settings['approval'] === $connection['key'];
		$last = get_transient( self::STATUS );
		$show_status = $approved && is_array( $last ) && ( $last['key'] ?? '' ) === $connection['key'];
		$pages = get_pages( array( 'post_status' => 'publish', 'sort_column' => 'post_title' ) );
		$dashboard = self::dashboard_url( $settings['dashboard'] );
		?>
		<div class="wrap">
			<h1><?php esc_html_e( 'Blue Lines AI Chat', 'blue-lines-ai-chat' ); ?></h1>
			<p>
				<?php
				/* translators: %1$s: WordPress plugin version, %2$s: widget asset version. */
				echo esc_html( sprintf( __( 'Plugin %1$s · Widget %2$s', 'blue-lines-ai-chat' ), self::VERSION, Widget_Release::VERSION ) );
				?>
				<?php if ( $dashboard ) : ?>
					· <a href="<?php echo esc_url( $dashboard, array( 'https' ) ); ?>" target="_blank" rel="noopener noreferrer"><?php esc_html_e( 'Manage in Blue Lines AI', 'blue-lines-ai-chat' ); ?></a>
				<?php endif; ?>
			</p>
			<?php settings_errors( self::OPTION ); ?>
			<h2><?php esc_html_e( 'Website connection', 'blue-lines-ai-chat' ); ?></h2>
			<p><code><?php echo esc_html( self::site_origin() ); ?></code></p>
			<p aria-live="polite"><?php echo esc_html( self::status_message( $show_status ? $last['status'] : '' ) ); ?>
				<?php if ( $show_status ) : ?>
					<time datetime="<?php echo esc_attr( gmdate( DATE_ATOM, (int) $last['at'] ) ); ?>"><?php echo esc_html( wp_date( get_option( 'date_format' ) . ' ' . get_option( 'time_format' ), (int) $last['at'] ) ); ?></time>
				<?php endif; ?>
			</p>
			<form action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" method="post">
				<input type="hidden" name="action" value="<?php echo esc_attr( self::TEST ); ?>">
				<?php wp_nonce_field( self::TEST ); ?>
				<button class="button" type="submit" <?php disabled( ! $approved ); ?>><?php esc_html_e( 'Test connection', 'blue-lines-ai-chat' ); ?></button>
			</form>
			<h2><?php esc_html_e( 'Chat settings', 'blue-lines-ai-chat' ); ?></h2>
			<form action="<?php echo esc_url( admin_url( 'options.php' ) ); ?>" method="post">
				<?php settings_fields( self::GROUP ); ?>
				<table class="form-table" role="presentation">
					<tr><th scope="row"><?php esc_html_e( 'Chatbot', 'blue-lines-ai-chat' ); ?></th>
						<td><label><input type="checkbox" name="blue_lines_ai_chat[enabled]" value="1" <?php checked( $settings['enabled'], true ); ?>> <?php esc_html_e( 'Enable on eligible pages', 'blue-lines-ai-chat' ); ?></label></td></tr>
					<tr><th scope="row"><label for="blai-api"><?php esc_html_e( 'Backend API URL', 'blue-lines-ai-chat' ); ?></label></th>
						<td><input type="url" id="blai-api" class="regular-text" name="blue_lines_ai_chat[api]" value="<?php echo esc_attr( $settings['api'] ); ?>">
							<p class="description"><?php esc_html_e( 'Use an HTTPS origin approved by the site operator.', 'blue-lines-ai-chat' ); ?></p></td></tr>
					<tr><th scope="row"><label for="blai-bot"><?php esc_html_e( 'Public chatbot ID', 'blue-lines-ai-chat' ); ?></label></th>
						<td><input type="text" id="blai-bot" class="regular-text" maxlength="36" name="blue_lines_ai_chat[bot]" value="<?php echo esc_attr( $settings['bot'] ); ?>"></td></tr>
					<tr><th scope="row"><label for="blai-dashboard"><?php esc_html_e( 'Dashboard management URL', 'blue-lines-ai-chat' ); ?></label></th>
						<td><input type="url" id="blai-dashboard" class="regular-text" name="blue_lines_ai_chat[dashboard]" value="<?php echo esc_attr( $settings['dashboard'] ); ?>"></td></tr>
					<tr><th scope="row"><label for="blai-consent"><?php esc_html_e( 'Data transmission consent', 'blue-lines-ai-chat' ); ?></label></th>
						<td><select id="blai-consent" name="blue_lines_ai_chat[consent]" aria-describedby="blai-consent-details">
							<option value="keep"><?php esc_html_e( 'Keep saved approval for the same connection', 'blue-lines-ai-chat' ); ?></option>
							<option value="approve"><?php esc_html_e( 'Approve the connection shown in this form', 'blue-lines-ai-chat' ); ?></option>
							<option value="revoke"><?php esc_html_e( 'Revoke approval', 'blue-lines-ai-chat' ); ?></option>
						</select>
						<p id="blai-consent-details" class="description"><?php esc_html_e( 'Loading the script sends the visitor IP address and website origin to the approved API. Opening chat sends the public chatbot ID and session information. Chat transmits visitor messages and may send messages and retrieved business context to OpenAI in approved live mode. The connection test sends the public ID and website origin to the API. Review your privacy notice before enabling chat.', 'blue-lines-ai-chat' ); ?></p>
						<p><?php echo esc_html( $approved ? __( 'Saved connection approved.', 'blue-lines-ai-chat' ) : __( 'Approval is required for this connection.', 'blue-lines-ai-chat' ) ); ?></p></td></tr>
					<tr><th scope="row"><label for="blai-selection"><?php esc_html_e( 'Page visibility', 'blue-lines-ai-chat' ); ?></label></th>
						<td><select id="blai-selection" name="blue_lines_ai_chat[selection]">
							<option value="all" <?php selected( $settings['selection'], 'all' ); ?>><?php esc_html_e( 'All eligible pages', 'blue-lines-ai-chat' ); ?></option>
							<option value="selected" <?php selected( $settings['selection'], 'selected' ); ?>><?php esc_html_e( 'Selected pages only', 'blue-lines-ai-chat' ); ?></option>
						</select></td></tr>
					<?php self::page_select( 'include', $settings['include'], $pages, __( 'Show on selected pages', 'blue-lines-ai-chat' ) ); ?>
					<?php self::page_select( 'exclude', $settings['exclude'], $pages, __( 'Exclude selected pages', 'blue-lines-ai-chat' ) ); ?>
					<tr><th scope="row"><label for="blai-device"><?php esc_html_e( 'Device visibility', 'blue-lines-ai-chat' ); ?></label></th>
						<td><select id="blai-device" name="blue_lines_ai_chat[device]">
							<option value="all" <?php selected( $settings['device'], 'all' ); ?>><?php esc_html_e( 'Desktop and mobile', 'blue-lines-ai-chat' ); ?></option>
							<option value="desktop" <?php selected( $settings['device'], 'desktop' ); ?>><?php esc_html_e( 'Desktop only', 'blue-lines-ai-chat' ); ?></option>
							<option value="mobile" <?php selected( $settings['device'], 'mobile' ); ?>><?php esc_html_e( 'Mobile only', 'blue-lines-ai-chat' ); ?></option>
						</select></td></tr>
					<tr><th scope="row"><?php esc_html_e( 'WooCommerce', 'blue-lines-ai-chat' ); ?></th>
						<td><label><input type="checkbox" name="blue_lines_ai_chat[woocommerce]" value="1" <?php checked( $settings['woocommerce'], true ); ?>> <?php esc_html_e( 'Include store, product, cart, checkout, and account views covered by the page rules', 'blue-lines-ai-chat' ); ?></label></td></tr>
					<tr><th scope="row"><?php esc_html_e( 'Shopping actions', 'blue-lines-ai-chat' ); ?></th>
						<td><label><input type="checkbox" name="blue_lines_ai_chat[shopping]" value="1" <?php checked( $settings['shopping'], true ); ?>> <?php esc_html_e( 'Allow enabled chatbots to open this store’s cart or account and add simple products after a visitor clicks Add to cart', 'blue-lines-ai-chat' ); ?></label></td></tr>
				</table>
				<?php submit_button(); ?>
			</form>
		</div>
		<?php
	}
}

Plugin::register();
