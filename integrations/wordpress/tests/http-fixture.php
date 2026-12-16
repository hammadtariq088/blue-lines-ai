<?php
// Install as a must-use plugin on the disposable fixture only.
defined( 'ABSPATH' ) && defined( 'BLAI_DISPOSABLE_WORDPRESS' ) && BLAI_DISPOSABLE_WORDPRESS || exit;

add_filter( 'pre_wp_mail', '__return_true' );
add_filter( 'pre_http_request', function ( $response, $args, $url ) {
	$api = 'https://blai-api.example.test';
	$origin = home_url();
	$bot = '55555555-5555-4555-8555-555555555555';
	if ( strpos( $url, $api . '/' ) !== 0 ) {
		return new WP_Error( 'fixture_egress_disabled' );
	}
	if ( ! $args['reject_unsafe_urls'] || $args['redirection'] !== 0 || ! $args['sslverify']
		|| ! empty( $args['cookies'] ) || isset( $args['headers']['Authorization'] )
		|| ( $args['headers']['Origin'] ?? '' ) !== $origin ) {
		return new WP_Error( 'insecure_fixture_request' );
	}
	$headers = array( 'access-control-allow-origin' => $origin );
	$widget = \BlueLinesAI\Chat\Widget_Release::class;
	if ( $url === $api . '/widget/v1/connection' && $args['method'] === 'POST' ) {
		if ( json_decode( $args['body'], true ) !== array( 'botId' => $bot, 'widgetVersion' => $widget::VERSION ) || $args['limit_response_size'] !== 1024 ) {
			return new WP_Error( 'invalid_fixture_connection_request' );
		}
		$body = wp_json_encode( array( 'publicId' => $bot, 'widgetVersion' => $widget::VERSION, 'mock' => true, 'runtime' => 'development' ) );
	} elseif ( $url === $api . $widget::ASSET_PATH && $args['method'] === 'GET' && $args['limit_response_size'] === 65536 ) {
		$headers['content-type'] = 'text/javascript';
		$body = file_get_contents( BLAI_DISPOSABLE_WIDGET_FILE );
	} else {
		return new WP_Error( 'unexpected_fixture_request' );
	}
	return array( 'response' => array( 'code' => 200 ), 'headers' => $headers, 'body' => $body );
}, 10, 3 );
