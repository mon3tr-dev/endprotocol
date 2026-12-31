//! 内置插件后端注册表：把独立插件 crate 的 dispatch 方法接入通用宿主命令
//! `plugin_backend_call`，同时通过 [`CloudHost`] 为插件提供受控的宿主能力。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use endprotocol_cloud_plugin::host::CloudHost;
use endprotocol_cloud_plugin::CloudBackend;
use serde_json::Value;

use crate::services::config_service::ConfigService;
use crate::utils::{http_client, paths};

struct HostBridge {
    config: Arc<Mutex<ConfigService>>,
}

impl CloudHost for HostBridge {
    fn config_get(&self, key: &str) -> Option<Value> {
        self.config.lock().ok()?.get::<Value>(key)
    }

    fn config_set(&self, key: &str, value: Value) -> Result<(), String> {
        let mut guard = self
            .config
            .lock()
            .map_err(|_| "Config lock poisoned".to_string())?;
        guard.set(key.to_string(), value).map_err(|e| e.to_string())
    }

    fn config_remove(&self, key: &str) -> bool {
        self.config
            .lock()
            .map(|mut guard| guard.remove(key))
            .unwrap_or(false)
    }

    fn config_get_all(&self) -> HashMap<String, Value> {
        self.config
            .lock()
            .map(|guard| guard.get_all())
            .unwrap_or_default()
    }

    fn create_http_client(&self) -> reqwest::Client {
        http_client::create_client()
    }

    fn describe_error(&self, error: &reqwest::Error) -> String {
        http_client::describe_error(error)
    }

    fn app_version(&self) -> String {
        env!("CARGO_PKG_VERSION").to_string()
    }

    fn app_data_dir(&self) -> Result<PathBuf, String> {
        paths::app_data_dir().map_err(|error| error.to_string())
    }
}

pub struct PluginBackendRegistry {
    cloud: CloudBackend,
}

impl PluginBackendRegistry {
    pub fn new(config: Arc<Mutex<ConfigService>>) -> Self {
        let host: Arc<dyn CloudHost> = Arc::new(HostBridge { config });
        Self {
            cloud: CloudBackend::new(host),
        }
    }

    pub async fn dispatch(
        &self,
        plugin_id: &str,
        method: &str,
        args: Option<Value>,
    ) -> Result<Value, String> {
        match plugin_id {
            "cloud" => self.cloud.dispatch(method, args).await,
            other => Err(format!("No backend is registered for plugin '{other}'")),
        }
    }
}
