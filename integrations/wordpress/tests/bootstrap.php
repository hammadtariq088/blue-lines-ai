<?php
// CLI setup and lifecycle checks for an explicitly marked disposable installation.
if ( 'cli' !== PHP_SAPI || $argc !== 3 ) {
	exit( 2 );
}

$site = realpath( $argv[1] );
if ( ! $site || ! is_file( $site . '/wp-config.php' )
	|| false === strpos( file_get_contents( $site . '/wp-config.php' ), "define('BLAI_DISPOSABLE_WORDPRESS', true);" ) ) {
	throw new RuntimeException( 'A marked disposable WordPress installation is required.' );
}

$stage = $argv[2];
if ( 'install' === $stage ) {
	define( 'WP_INSTALLING', true );
}
require $site . '/wp-load.php';
require_once ABSPATH . 'wp-admin/includes/plugin.php';
require_once ABSPATH . 'wp-admin/includes/upgrade.php';

function fixture_assert( $condition, $message ) {
	if ( ! $condition ) {
		throw new RuntimeException( $message );
	}
}

$plugin = 'blue-lines-ai-chat/blue-lines-ai-chat.php';
$option = 'blue_lines_ai_chat';
$status = 'blue_lines_ai_chat_connection';

if ( 'install' === $stage ) {
	fixture_assert( ! is_blog_installed(), 'Use a fresh disposable database for installation.' );
	wp_install( 'Blue Lines WordPress Fixture', 'blai_fixture_admin', 'wp-admin@example.invalid', true, '', 'blai-local-admin-fixture' );
	$subscriber = wp_create_user( 'blai_fixture_reader', 'blai-local-reader-fixture', 'wp-reader@example.invalid' );
	fixture_assert( ! is_wp_error( $subscriber ), 'Could not create a fixture subscriber.' );
	( new WP_User( $subscriber ) )->set_role( 'subscriber' );
	fixture_assert( null === activate_plugin( $plugin ), 'ZIP plugin activation failed.' );
	$saved = get_option( $option );
	fixture_assert( false === $saved['enabled'] && '' === $saved['approval'], 'Activation must start without consent or an enabled widget.' );
	foreach ( array( 'woocommerce/woocommerce.php', 'elementor/elementor.php' ) as $optional ) {
		if ( is_file( WP_PLUGIN_DIR . '/' . $optional ) ) {
			$result = activate_plugin( $optional );
			fixture_assert( null === $result, 'Could not activate fixture plugin ' . $optional );
		}
	}
	echo "WordPress installation and ZIP activation passed\n";
} elseif ( 'seed' === $stage ) {
	$fixtures = array();
	foreach ( array( 'gutenberg', 'elementor', 'excluded', 'protected' ) as $name ) {
		$id = wp_insert_post( array(
			'post_status' => 'publish', 'post_type' => 'page', 'post_title' => 'Fixture ' . $name,
			'post_content' => '<!-- wp:paragraph --><p>Fixture content</p><!-- /wp:paragraph -->',
			'post_password' => 'protected' === $name ? 'fixture-password' : '',
		) );
		fixture_assert( $id > 0, 'Could not create fixture page.' );
		$fixtures[ $name ] = $id;
	}
	if ( did_action( 'elementor/loaded' ) ) {
		update_post_meta( $fixtures['elementor'], '_elementor_edit_mode', 'builder' );
		update_post_meta( $fixtures['elementor'], '_elementor_data', wp_slash( wp_json_encode( array(
			array(
				'id' => 'f671000', 'elType' => 'container', 'settings' => array(), 'elements' => array(
					array( 'id' => 'f671001', 'elType' => 'widget', 'widgetType' => 'heading',
						'settings' => array( 'title' => 'Fixture Elementor heading' ), 'elements' => array() ),
				),
			),
		) ) ) );
		$fixtures['elementor_active'] = true;
	}
	if ( function_exists( 'wc_get_page_id' ) ) {
		update_option( 'woocommerce_coming_soon', 'no' );
		foreach ( array( 'shop', 'cart', 'checkout', 'myaccount' ) as $commerce ) {
			$id = wp_insert_post( array(
				'post_type' => 'page', 'post_status' => 'publish', 'post_title' => 'Fixture ' . $commerce,
				'post_content' => 'shop' === $commerce ? '' : '[woocommerce_' . $commerce . ']',
			) );
			update_option( 'woocommerce_' . $commerce . '_page_id', $id );
			$fixtures[ $commerce ] = $id;
		}
		$product = new WC_Product_Simple();
		$product->set_name( 'Fixture product' );
		$product->set_regular_price( '10.00' );
		$product->set_status( 'publish' );
		$fixtures['product'] = $product->save();
	}
	echo wp_json_encode( $fixtures ) . "\n";
} elseif ( 'remove' === $stage ) {
	$before = get_option( $option );
	set_transient( $status, array( 'probe' => 'fixture' ), HOUR_IN_SECONDS );
	deactivate_plugins( $plugin );
	fixture_assert( $before === get_option( $option ) && false === get_transient( $status ), 'Deactivation should preserve local settings and clear diagnostic results.' );
	$network = 0;
	add_filter( 'pre_http_request', function() use ( &$network ) { ++$network; return new WP_Error( 'fixture_denied' ); }, PHP_INT_MIN );
	uninstall_plugin( $plugin );
	fixture_assert( false === get_option( $option ) && 0 === $network, 'Uninstall must remove only local settings.' );
	echo "Deactivation and local-only uninstall passed\n";
} else {
	exit( 2 );
}
