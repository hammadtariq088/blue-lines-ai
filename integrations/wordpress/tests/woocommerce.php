<?php
// Run only against an explicitly marked, disposable WordPress installation.
if ( ! defined( 'ABSPATH' ) ) {
    if ( PHP_SAPI !== 'cli' || empty( $argv[1] ) || ! is_file( $argv[1] . '/wp-load.php' ) ) {
        throw new RuntimeException( 'Provide the disposable WordPress directory.' );
    }
    require_once $argv[1] . '/wp-load.php';
}
if ( ! defined( 'BLAI_DISPOSABLE_WORDPRESS' ) || ! BLAI_DISPOSABLE_WORDPRESS ) {
    throw new RuntimeException( 'A marked disposable WordPress installation is required.' );
}
require_once ABSPATH . 'wp-admin/includes/plugin.php';
if (is_wp_error(activate_plugin('blue-lines-ai-chat/blue-lines-ai-chat.php'))) throw new RuntimeException('Plugin failed activation');
function check_fixture($condition, $message) { if (!$condition) throw new RuntimeException($message); }
check_fixture(class_exists('WooCommerce'), 'WooCommerce inactive');
check_fixture(BlueLinesAI\Chat\Widget_Release::VERSION === '0.8.0', 'Widget release did not match');
$options = get_option('blue_lines_ai_chat');
check_fixture($options['shopping'] === false, 'Shopping must default to off');
update_option('woocommerce_coming_soon','no');
update_option('woocommerce_currency','PKR');
$simple = new WC_Product_Simple();
$simple->set_name('Synthetic Pink Salt');
$simple->set_regular_price('1100');
$simple->set_sale_price('900');
$simple->set_status('publish');
$simple_id = $simple->save();
$hidden = new WC_Product_Simple();
$hidden->set_name('Synthetic Hidden Product');
$hidden->set_catalog_visibility('hidden');
$hidden->set_regular_price('100');
$hidden->set_status('publish');
$hidden_id = $hidden->save();
$out = new WC_Product_Simple();
$out->set_name('Synthetic Out Of Stock');
$out->set_stock_status('outofstock');
$out->set_regular_price('200');
$out->set_status('publish');
$out_id = $out->save();
$variable = new WC_Product_Variable();
$variable->set_name('Synthetic Fixture Fragrance');
$variable->set_status('publish');
$size = new WC_Product_Attribute();
$size->set_name('Size');
$size->set_options(['50 ml']);
$size->set_visible(true);
$size->set_variation(true);
$variable->set_attributes([$size]);
$variable_id = $variable->save();
$variation = new WC_Product_Variation();
$variation->set_parent_id($variable_id);
$variation->set_attributes(['size'=>'50 ml']);
$variation->set_regular_price('1200');
$variation->set_status('publish');
$variation_id = $variation->save();
WC_Product_Variable::sync($variable_id);
$request = new WP_REST_Request('GET','/wc/store/v1/products');
$request->set_param('include',[$simple_id,$hidden_id,$out_id,$variable_id]);
$request->set_param('catalog_visibility','visible');
$response = rest_do_request($request);
check_fixture($response->get_status() === 200, 'Store API catalogue failed');
$products = array_column($response->get_data(), null, 'id');
check_fixture(isset($products[$simple_id],$products[$variable_id],$products[$out_id]) && !isset($products[$hidden_id]), 'Visibility failed');
check_fixture($products[$simple_id]['prices']->currency_code === 'PKR', 'Currency failed');
check_fixture($products[$out_id]['is_in_stock'] === false, 'Stock check failed');
check_fixture(count($products[$variable_id]['variations']) === 1, 'Variation not returned');
check_fixture($products[$simple_id]['prices']->price !== $products[$simple_id]['prices']->regular_price, 'Sale price not returned');
$cart = new WP_REST_Request('POST','/wc/store/v1/cart/add-item');
$cart->set_param('id',$simple_id);
$cart->set_param('quantity',1);
check_fixture(rest_do_request($cart)->get_status() >= 400,'Nonce-less mutation accepted');

$read_cart = rest_do_request(new WP_REST_Request('GET','/wc/store/v1/cart'));
$headers = array_change_key_case($read_cart->get_headers());
check_fixture(!empty($headers['nonce']), 'WooCommerce cart nonce not returned');
$cart->set_header('Nonce',$headers['nonce']);
$added = rest_do_request($cart);
check_fixture(in_array($added->get_status(), [200, 201], true), 'Valid same-session cart addition failed: ' . $added->get_status());
$items = $added->get_data()['items'];
check_fixture(isset($items[0]) && (int)$items[0]['id'] === $simple_id, 'Expected item missing from cart');
$add_variation = new WP_REST_Request('POST','/wc/store/v1/cart/add-item');
$add_variation->set_header('Nonce',$headers['nonce']);
$add_variation->set_param('id',$variation_id);
$add_variation->set_param('quantity',1);
$add_variation->set_param('variation',[['attribute'=>'Size','value'=>'50 ml']]);
$variation_result = rest_do_request($add_variation);
check_fixture(in_array($variation_result->get_status(), [200, 201], true), 'Valid selected variation failed: ' . $variation_result->get_status());
$existing = rest_do_request(new WP_REST_Request('GET','/wc/store/v1/cart'));
$cart_ids = array_map('intval', array_column($existing->get_data()['items'], 'id'));
check_fixture(in_array($simple_id, $cart_ids, true) && in_array($variation_id, $cart_ids, true), 'Existing cart items not preserved');
echo "WordPress plugin activation, visibility, variation, sale, currency and cart assertions passed.\n";
