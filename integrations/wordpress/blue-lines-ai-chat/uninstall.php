<?php
defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

function blue_lines_ai_chat_remove_local_settings() {
	delete_option( 'blue_lines_ai_chat' );
	delete_transient( 'blue_lines_ai_chat_connection' );
}

if ( ! is_multisite() ) {
	blue_lines_ai_chat_remove_local_settings();
	return;
}

for ( $offset = 0; ; $offset += 100 ) {
	$sites = get_sites( array( 'fields' => 'ids', 'number' => 100, 'offset' => $offset, 'orderby' => 'id', 'order' => 'ASC' ) );
	foreach ( $sites as $site ) {
		switch_to_blog( (int) $site );
		blue_lines_ai_chat_remove_local_settings();
		restore_current_blog();
	}
	if ( count( $sites ) < 100 ) {
		break;
	}
}
