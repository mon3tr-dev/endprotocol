pub mod account_service;
pub mod arknights_gacha_service;
pub mod arknights_service;
pub mod avatar_cache_service;
pub mod char_detail_service;
pub mod char_wiki_detail_service;
pub mod cloud_gacha;
pub mod cloud_service;
pub mod config_service;
pub mod cred_recovery;
pub mod data_query;
pub mod feed_service;
pub mod feed_web_service;
pub mod gacha_service;
pub mod game_launcher_service;
pub mod network_service;
pub mod plugin_permissions;
#[cfg(desktop)]
pub mod native_plugin_child;
#[cfg(desktop)]
pub mod native_plugin_runtime;
pub mod plugin_service;
pub mod secret_registry;
pub mod secret_store;
pub mod skland_service;
pub mod system_resource_service;
